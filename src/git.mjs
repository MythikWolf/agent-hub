// Zero-dependency Git Inspector, Write/Branch/PR API & Async Hidden-Ref Checkpoint Engine.
// Uses Node >=22.13.0 built-ins only. Never calls execSync/execFileSync/rmSync on the event loop;
// always spawns git/gh via async execFile(..., { shell: false }), enforces strict path traversal
// guards inside the repository root, handles -z / unquoted paths safely, and uses byte-safe UTF-8
// truncation. Never runs redactSecrets() on raw patches intended for git apply.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCommand } from './runners/env.mjs';

function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export const MAX_DIFF_BYTES = 256 * 1024;
export const CHECKPOINT_REF_PREFIX = 'refs/agent-hub/checkpoints/';

const GIT_TIMEOUT_MS = 20_000;
const GH_TIMEOUT_MS = 25_000;
const MAX_UNTRACKED_DIFF_FILE_BYTES = 512 * 1024;
const MAX_UNTRACKED_STATUS_FILES = 500;
const IS_WIN = process.platform === 'win32';

const REF_RE = /^[A-Za-z0-9._/@^~-]+$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/;
const REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

function normPathCompare(p) {
  const norm = path.normalize(path.resolve(String(p || ''))).replace(/[\\/]+$/, (m) =>
    m.length > 1 && !/^[A-Za-z]:\\$/.test(path.resolve(String(p || ''))) ? '' : m,
  );
  return IS_WIN ? norm.toLowerCase() : norm;
}

/**
 * Byte-safe UTF-8 truncation that never splits a multi-byte codepoint or emits U+FFFD.
 */
export function truncateUtf8Bytes(input, maxBytes = MAX_DIFF_BYTES) {
  const text = String(input ?? '');
  const limit = Math.max(0, Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : MAX_DIFF_BYTES);
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) {
    return { text, truncated: false, byteLength: buf.length };
  }
  if (limit === 0) {
    return { text: '', truncated: buf.length > 0, byteLength: 0 };
  }
  let end = limit;
  // If buf[limit] is a UTF-8 continuation byte (10xxxxxx), walk back to its lead byte and exclude it.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  const sliced = buf.subarray(0, end);
  return { text: sliced.toString('utf8'), truncated: true, byteLength: sliced.length };
}

/**
 * Unquote a git C-quoted path (e.g. `"dir/file \"name\" \344\270\255.txt"`).
 */
export function unquoteGitPath(rawPath) {
  const s = String(rawPath ?? '');
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) {
    return s;
  }
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const next = inner[i + 1];
    if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 2 < inner.length && inner[i + 2] >= '0' && inner[i + 2] <= '7') {
        oct += inner[i + 2];
        if (i + 3 < inner.length && inner[i + 3] >= '0' && inner[i + 3] <= '7') {
          oct += inner[i + 3];
        }
      }
      bytes.push(Number.parseInt(oct, 8) & 0xff);
      i += oct.length;
      continue;
    }
    i += 1;
    switch (next) {
      case 'n':
        bytes.push(0x0a);
        break;
      case 'r':
        bytes.push(0x0d);
        break;
      case 't':
        bytes.push(0x09);
        break;
      case 'b':
        bytes.push(0x08);
        break;
      case 'f':
        bytes.push(0x0c);
        break;
      case 'a':
        bytes.push(0x07);
        break;
      case 'v':
        bytes.push(0x0b);
        break;
      case '"':
        bytes.push(0x22);
        break;
      case '\\':
        bytes.push(0x5c);
        break;
      default:
        for (const b of Buffer.from(next, 'utf8')) bytes.push(b);
        break;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function validateGitRef(rawRef, fieldName = 'ref') {
  const s = String(rawRef ?? '').trim();
  if (
    !s ||
    s.length > 240 ||
    s.startsWith('-') ||
    s.includes('..') ||
    s.includes('@{') ||
    s.includes('//') ||
    s.endsWith('/') ||
    s.endsWith('.') ||
    /\.lock$/i.test(s) ||
    !REF_RE.test(s)
  ) {
    throw statusError(400, `Invalid git ${fieldName}`);
  }
  return s;
}

export function validateBranchName(rawBranch, fieldName = 'branch') {
  const s = String(rawBranch ?? '').trim();
  if (
    !s ||
    s.startsWith('-') ||
    s.includes('..') ||
    s.includes('@{') ||
    s.includes('//') ||
    s.includes('\\') ||
    s.endsWith('/') ||
    s.endsWith('.') ||
    /\.lock$/i.test(s) ||
    s.split('/').some((seg) => !seg || seg.startsWith('.') || /\.lock$/i.test(seg)) ||
    !BRANCH_RE.test(s)
  ) {
    throw statusError(400, `Invalid ${fieldName} name`);
  }
  return s;
}

export function sanitizeCheckpointSegment(raw, fallback = 'default') {
  let s = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64);
  if (/\.lock$/i.test(s)) s = s.replace(/\.lock$/i, '-lock');
  return s || fallback;
}

async function canonicalRealpath(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  try {
    return await fs.realpath(abs);
  } catch {
    const tail = [];
    let cur = abs;
    for (let i = 0; i < 40; i++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const real = await fs.realpath(cur);
        return path.join(real, ...tail);
      } catch {
        /* keep walking */
      }
    }
    return abs;
  }
}

/**
 * Resolve a user-provided path strictly inside `repoRoot`.
 * Refuses NUL bytes, `..` traversal, symlink escapes outside repoRoot, and any `.git` segment.
 */
export async function resolveSafeRepoPath(repoRoot, rawPath) {
  const raw = String(rawPath ?? '');
  if (!raw || !raw.trim() || raw.includes('\0') || /[\r\n]/.test(raw)) {
    throw statusError(400, 'Invalid file path');
  }
  const normalizedInput = raw.trim();
  const rootReal = await canonicalRealpath(repoRoot);
  const candidateAbs = path.resolve(rootReal, normalizedInput);
  const candidateReal = await canonicalRealpath(candidateAbs);
  const rel = path.relative(rootReal, candidateReal);

  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw statusError(400, `Path escapes repository root: ${normalizedInput}`);
  }
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  if (!segments.length) {
    throw statusError(400, 'Invalid file path');
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.toLowerCase() === '.git') {
      throw statusError(400, `Access to restricted path segment '${seg}' is forbidden`);
    }
  }
  return {
    abs: candidateReal,
    relPosix: segments.join('/'),
  };
}

export function execGit(
  args,
  cwd,
  { env = process.env, timeout = GIT_TIMEOUT_MS, maxBuffer = 8 * 1024 * 1024, encoding = 'utf8' } = {},
) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer,
        encoding,
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            code: typeof err.code === 'number' ? err.code : 1,
            enoent: err.code === 'ENOENT',
            stdout: encoding === 'buffer' ? stdout || Buffer.alloc(0) : String(stdout || ''),
            stderr: String(stderr || err.message || ''),
          });
        } else {
          resolve({
            ok: true,
            code: 0,
            enoent: false,
            stdout: encoding === 'buffer' ? stdout || Buffer.alloc(0) : String(stdout || ''),
            stderr: String(stderr || ''),
          });
        }
      },
    );
  });
}

function execGitStdin(args, input, cwd, { env = process.env, timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (ok, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout: stdout.trim(), stderr: stderr.trim() });
    };

    let child;
    try {
      child = spawn('git', args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      stderr = err?.message || String(err);
      return finish(false, 1);
    }

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      stderr = stderr || `git timed out after ${timeout}ms`;
      finish(false, -1);
    }, timeout);
    timer.unref?.();

    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      stderr = err?.message || String(err);
      finish(false, 1);
    });
    child.on('close', (code) => {
      finish(code === 0, typeof code === 'number' ? code : 1);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(String(input ?? ''));
  });
}

function execGh(args, cwd, { env = process.env, timeout = GH_TIMEOUT_MS, maxBuffer = 4 * 1024 * 1024, ghBin = 'gh' } = {}) {
  let bin;
  let fullArgs;
  if (Array.isArray(ghBin) && ghBin.length > 0) {
    bin = String(ghBin[0]);
    fullArgs = [...ghBin.slice(1).map((a) => String(a)), ...args];
  } else {
    const rawBin = String(ghBin || 'gh');
    const resolved = IS_WIN ? resolveCommand(rawBin, { env }) : null;
    bin = resolved?.file || rawBin;
    fullArgs = resolved?.prefixArgs?.length ? [...resolved.prefixArgs, ...args] : args;
  }
  return new Promise((resolve) => {
    execFile(
      bin,
      fullArgs,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            code: typeof err.code === 'number' ? err.code : 1,
            ghMissing: err.code === 'ENOENT',
            stdout: String(stdout || ''),
            stderr: String(stderr || err.message || ''),
          });
        } else {
          resolve({
            ok: true,
            code: 0,
            ghMissing: false,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
          });
        }
      },
    );
  });
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function resolveGitRoot(cwd, { env = process.env } = {}) {
  const candidate = cwd && String(cwd).trim() ? path.resolve(String(cwd).trim()) : process.cwd();
  try {
    const st = await fs.stat(candidate);
    if (!st.isDirectory()) {
      return { ok: false, isGit: false, root: '', gitDir: '', gitCommonDir: '', isWorktree: false };
    }
  } catch {
    return { ok: false, isGit: false, root: '', gitDir: '', gitCommonDir: '', isWorktree: false };
  }

  const rev = await execGit(['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], candidate, { env });
  if (!rev.ok || !rev.stdout.trim()) {
    return { ok: false, isGit: false, root: '', gitDir: '', gitCommonDir: '', isWorktree: false };
  }
  const lines = rev.stdout.trim().split(/\r?\n/);
  const root = path.resolve(lines[0] || '');
  if (!root) {
    return { ok: false, isGit: false, root: '', gitDir: '', gitCommonDir: '', isWorktree: false };
  }
  const rawGitDir = lines[1] || '.git';
  const rawCommonDir = lines[2] || rawGitDir;
  const gitDir = path.isAbsolute(rawGitDir) ? path.resolve(rawGitDir) : path.resolve(candidate, rawGitDir);
  const gitCommonDir = path.isAbsolute(rawCommonDir) ? path.resolve(rawCommonDir) : path.resolve(candidate, rawCommonDir);

  let isWorktree = false;
  try {
    const dotGitStat = await fs.lstat(path.join(root, '.git'));
    isWorktree = dotGitStat.isFile();
  } catch {
    isWorktree = normPathCompare(gitDir) !== normPathCompare(gitCommonDir);
  }

  return { ok: true, isGit: true, root, gitDir, gitCommonDir, isWorktree };
}

async function requireGitRoot(cwd, env = process.env) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    throw statusError(400, 'Directory is not a git repository');
  }
  return ctx;
}

async function hasHeadCommit(root, env = process.env) {
  const res = await execGit(['rev-parse', '--verify', '--quiet', 'HEAD'], root, { env });
  return res.ok && Boolean(res.stdout.trim());
}

/**
 * Parse `git diff --numstat -z` output, including rename entries (`add\tdel\t\0orig\0new\0`).
 * Returns Map<path, { additions, deletions, binary, origPath? }>.
 */
export function parseNumstatZ(stdout) {
  const map = new Map();
  const tokens = String(stdout || '').split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    const tab1 = rec.indexOf('\t');
    if (tab1 === -1) continue;
    const tab2 = rec.indexOf('\t', tab1 + 1);
    if (tab2 === -1) continue;
    const rawAdd = rec.slice(0, tab1);
    const rawDel = rec.slice(tab1 + 1, tab2);
    let filePath = rec.slice(tab2 + 1);
    let origPath = '';
    if (!filePath) {
      // Rename/copy entry in -z mode: empty path field followed by origPath\0newPath\0
      origPath = tokens[i + 1] || '';
      filePath = tokens[i + 2] || '';
      i += 2;
    }
    if (!filePath) continue;
    const binary = rawAdd === '-' || rawDel === '-';
    const additions = binary ? 0 : Number(rawAdd) || 0;
    const deletions = binary ? 0 : Number(rawDel) || 0;
    const prev = map.get(filePath);
    if (prev) {
      prev.additions += additions;
      prev.deletions += deletions;
      prev.binary = prev.binary || binary;
      if (origPath && !prev.origPath) prev.origPath = origPath;
    } else {
      map.set(filePath, { additions, deletions, binary, ...(origPath ? { origPath } : {}) });
    }
  }
  return map;
}

/**
 * Parse `git status --porcelain=v2 --branch -z` output cleanly (spaces & unicode safe).
 */
export function parsePorcelainV2Z(stdout) {
  let branch = '';
  let upstream = '';
  let ahead = 0;
  let behind = 0;
  let headOid = '';
  const entries = [];

  const tokens = String(stdout || '').split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      if (rec.startsWith('# branch.head ')) {
        branch = rec.slice('# branch.head '.length).trim();
      } else if (rec.startsWith('# branch.upstream ')) {
        upstream = rec.slice('# branch.upstream '.length).trim();
      } else if (rec.startsWith('# branch.oid ')) {
        headOid = rec.slice('# branch.oid '.length).trim();
      } else if (rec.startsWith('# branch.ab ')) {
        const m = /\+(\d+)\s+-(\d+)/.exec(rec);
        if (m) {
          ahead = Number(m[1]) || 0;
          behind = Number(m[2]) || 0;
        }
      }
      continue;
    }

    const kind = rec[0];
    if (kind === '?') {
      const filePath = rec.slice(2);
      if (filePath) {
        entries.push({
          path: filePath,
          status: '??',
          xy: '??',
          staged: false,
          unstaged: true,
          untracked: true,
        });
      }
      continue;
    }

    if (kind === '1') {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const m = /^1 (..) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (.*)$/.exec(rec);
      if (!m) continue;
      const xy = m[1];
      const filePath = m[8];
      const x = xy[0];
      const y = xy[1];
      const status = x !== '.' ? x : y !== '.' ? y : 'M';
      entries.push({
        path: filePath,
        status,
        xy,
        staged: x !== '.',
        unstaged: y !== '.',
        untracked: false,
      });
      continue;
    }

    if (kind === '2') {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const m = /^2 (..) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (.*)$/.exec(rec);
      const origPath = tokens[i + 1] || '';
      i += 1;
      if (!m) continue;
      const xy = m[1];
      const filePath = m[9];
      const x = xy[0];
      const y = xy[1];
      const status = x !== '.' ? x : y !== '.' ? y : 'R';
      entries.push({
        path: filePath,
        origPath,
        status,
        xy,
        staged: x !== '.',
        unstaged: y !== '.',
        untracked: false,
      });
      continue;
    }

    if (kind === 'u') {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const m = /^u (..) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (.*)$/.exec(rec);
      if (!m) continue;
      entries.push({
        path: m[10],
        status: 'U',
        xy: m[1],
        staged: true,
        unstaged: true,
        untracked: false,
      });
    }
  }

  return { branch, upstream, ahead, behind, headOid, entries };
}

function isBinaryBuffer(buf) {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countTextLines(text) {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  if (text.endsWith('\n')) count -= 1;
  return Math.max(0, count);
}

async function readUntrackedFileSafe(abs, maxBytes) {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fh;
  try {
    fh = await fs.open(abs, openFlags);
    const st = await fh.stat();
    if (!st.isFile()) {
      return { isFile: false, tooLarge: false, size: st.size, buf: null };
    }
    if (st.size > maxBytes) {
      return { isFile: true, tooLarge: true, size: st.size, buf: null };
    }
    const buf = await fh.readFile();
    return { isFile: true, tooLarge: false, size: buf.length, buf };
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function inspectUntrackedFile(repoRoot, relPosix) {
  try {
    const { abs } = await resolveSafeRepoPath(repoRoot, relPosix);
    const res = await readUntrackedFileSafe(abs, MAX_UNTRACKED_DIFF_FILE_BYTES);
    if (!res.isFile) {
      return { binary: false, additions: 0, text: null, size: res.size };
    }
    if (res.tooLarge) {
      return { binary: true, additions: 0, text: null, size: res.size };
    }
    const { buf } = res;
    if (isBinaryBuffer(buf)) {
      return { binary: true, additions: 0, text: null, size: buf.length };
    }
    const text = buf.toString('utf8');
    return { binary: false, additions: countTextLines(text), text, size: buf.length };
  } catch {
    return { binary: false, additions: 0, text: null, size: 0 };
  }
}

/**
 * Synthesize a standard unified diff for an untracked file (never redacted).
 */
export async function synthesizeUntrackedDiff(repoRoot, relPosix, { maxBytes = MAX_UNTRACKED_DIFF_FILE_BYTES } = {}) {
  try {
    const { abs } = await resolveSafeRepoPath(repoRoot, relPosix);
    const safeLimit = Math.min(maxBytes, MAX_UNTRACKED_DIFF_FILE_BYTES);
    const res = await readUntrackedFileSafe(abs, safeLimit);
    if (!res.isFile) return { rawDiff: '', binary: false, additions: 0 };

    if (res.tooLarge) {
      return {
        rawDiff: [
          `diff --git a/${relPosix} b/${relPosix}`,
          'new file mode 100644',
          `Binary files /dev/null and b/${relPosix} differ`,
        ].join('\n') + '\n',
        binary: true,
        additions: 0,
      };
    }

    const { buf } = res;
    if (isBinaryBuffer(buf)) {
      return {
        rawDiff: [
          `diff --git a/${relPosix} b/${relPosix}`,
          'new file mode 100644',
          `Binary files /dev/null and b/${relPosix} differ`,
        ].join('\n') + '\n',
        binary: true,
        additions: 0,
      };
    }

    const normalized = buf.toString('utf8').replace(/\r\n/g, '\n');
    if (normalized.length === 0) {
      return {
        rawDiff: [
          `diff --git a/${relPosix} b/${relPosix}`,
          'new file mode 100644',
          '--- /dev/null',
          `+++ b/${relPosix}`,
        ].join('\n') + '\n',
        binary: false,
        additions: 0,
      };
    }

    const endsWithNewline = normalized.endsWith('\n');
    const lines = endsWithNewline ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
    const header = [
      `diff --git a/${relPosix} b/${relPosix}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relPosix}`,
      `@@ -0,0 +1,${lines.length} @@`,
    ];
    const body = lines.map((l) => `+${l}`);
    if (!endsWithNewline) {
      body.push('\\ No newline at end of file');
    }
    return {
      rawDiff: `${header.join('\n')}\n${body.join('\n')}\n`,
      binary: false,
      additions: lines.length,
    };
  } catch {
    return { rawDiff: '', binary: false, additions: 0 };
  }
}

function stripDiffPrefix(p, prefix) {
  const unquoted = unquoteGitPath(p.trim());
  if (unquoted === '/dev/null') return '/dev/null';
  if (unquoted.startsWith(prefix)) return unquoted.slice(prefix.length);
  return unquoted;
}

function parseDiffGitHeaderPaths(headerLine) {
  const rest = headerLine.slice('diff --git '.length);
  // Quoted case: "a/..." "b/..."
  const quotedBoth = /^("(?:[^"\\]|\\.)+") ("(?:[^"\\]|\\.)+")$/.exec(rest);
  if (quotedBoth) {
    return {
      oldPath: stripDiffPrefix(quotedBoth[1], 'a/'),
      newPath: stripDiffPrefix(quotedBoth[2], 'b/'),
    };
  }
  // Exact symmetric unquoted case: a/<X> b/<X> (handles spaces and even " b/" inside X!)
  if (rest.startsWith('a/') && (rest.length - 5) % 2 === 0) {
    const half = (rest.length - 5) / 2;
    const left = rest.slice(2, 2 + half);
    if (rest.slice(2 + half, 5 + half) === ' b/' && rest.slice(5 + half) === left) {
      return { oldPath: left, newPath: left };
    }
  }
  // General fallback
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  if (m) {
    return { oldPath: unquoteGitPath(m[1]), newPath: unquoteGitPath(m[2]) };
  }
  return { oldPath: '', newPath: '' };
}

/**
 * Parse a unified git diff into structured file entries with hunks, line numbers, stats, and raw per-file patch.
 */
export function parseUnifiedDiff(rawDiff) {
  const text = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];

  const blocks = [];
  const lines = text.split('\n');
  let curLines = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ') && curLines.length > 0) {
      blocks.push(curLines);
      curLines = [line];
    } else {
      curLines.push(line);
    }
  }
  if (curLines.length > 0) blocks.push(curLines);

  const files = [];
  for (const block of blocks) {
    // Trim trailing empty string caused by final newline
    while (block.length > 0 && block[block.length - 1] === '') block.pop();
    if (!block.length) continue;

    let oldPath = '';
    let newPath = '';
    let status = 'M';
    let binary = false;
    let additions = 0;
    let deletions = 0;
    const hunks = [];
    let currentHunk = null;
    let oldLine = 0;
    let newLine = 0;

    for (const line of block) {
      if (line.startsWith('diff --git ')) {
        const parsed = parseDiffGitHeaderPaths(line);
        oldPath = parsed.oldPath;
        newPath = parsed.newPath;
        continue;
      }
      if (line.startsWith('new file mode ')) {
        status = 'A';
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        status = 'D';
        continue;
      }
      if (line.startsWith('rename from ')) {
        status = 'R';
        oldPath = unquoteGitPath(line.slice('rename from '.length).trim());
        continue;
      }
      if (line.startsWith('rename to ')) {
        status = 'R';
        newPath = unquoteGitPath(line.slice('rename to '.length).trim());
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        binary = true;
        continue;
      }
      if (line.startsWith('--- ')) {
        const p = stripDiffPrefix(line.slice(4), 'a/');
        if (p === '/dev/null') status = 'A';
        else if (p) oldPath = p;
        continue;
      }
      if (line.startsWith('+++ ')) {
        const p = stripDiffPrefix(line.slice(4), 'b/');
        if (p === '/dev/null') status = 'D';
        else if (p) newPath = p;
        continue;
      }
      if (line.startsWith('@@ ')) {
        const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
        const oldStart = hm ? Number(hm[1]) : 0;
        const oldLines = hm ? (hm[2] !== undefined ? Number(hm[2]) : 1) : 0;
        const newStart = hm ? Number(hm[3]) : 0;
        const newLines = hm ? (hm[4] !== undefined ? Number(hm[4]) : 1) : 0;
        oldLine = oldStart;
        newLine = newStart;
        currentHunk = {
          header: line,
          oldStart,
          oldLines,
          newStart,
          newLines,
          lines: [],
        };
        hunks.push(currentHunk);
        continue;
      }
      if (!currentHunk) continue;
      if (line.startsWith('+')) {
        additions += 1;
        currentHunk.lines.push({ type: 'add', text: line.slice(1), oldLine: null, newLine });
        newLine += 1;
      } else if (line.startsWith('-')) {
        deletions += 1;
        currentHunk.lines.push({ type: 'del', text: line.slice(1), oldLine, newLine: null });
        oldLine += 1;
      } else if (line.startsWith('\\')) {
        currentHunk.lines.push({ type: 'meta', text: line, oldLine: null, newLine: null });
      } else {
        const ctxText = line.startsWith(' ') ? line.slice(1) : line;
        currentHunk.lines.push({ type: 'context', text: ctxText, oldLine, newLine });
        oldLine += 1;
        newLine += 1;
      }
    }

    const filePath = newPath && newPath !== '/dev/null' ? newPath : oldPath;
    if (!filePath) continue;
    files.push({
      path: filePath,
      ...(status === 'R' && oldPath && oldPath !== filePath ? { origPath: oldPath } : {}),
      status,
      binary,
      additions,
      deletions,
      hunks,
      rawDiff: `${block.join('\n')}\n`,
    });
  }

  return files;
}

/**
 * Full async Git status inspector: branch, upstream, ahead/behind, file list, per-file +/- stats, untracked line counts.
 */
export async function getGitStatus(cwd, { env = process.env } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return {
      ok: true,
      isGit: false,
      root: '',
      branch: '',
      upstream: '',
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      totals: { files: 0, additions: 0, deletions: 0 },
    };
  }

  const [statusRes, unstagedNumRes, stagedNumRes] = await Promise.all([
    execGit(['status', '--porcelain=v2', '--branch', '-z', '-uall'], ctx.root, { env }),
    execGit(['diff', '--numstat', '-z'], ctx.root, { env }),
    execGit(['diff', '--cached', '--numstat', '-z'], ctx.root, { env }),
  ]);

  if (!statusRes.ok) {
    return {
      ok: false,
      isGit: true,
      root: ctx.root,
      branch: '',
      upstream: '',
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      totals: { files: 0, additions: 0, deletions: 0 },
      error: (statusRes.stderr || 'git status failed').trim(),
    };
  }

  const parsed = parsePorcelainV2Z(statusRes.stdout);
  const unstagedMap = unstagedNumRes.ok ? parseNumstatZ(unstagedNumRes.stdout) : new Map();
  const stagedMap = stagedNumRes.ok ? parseNumstatZ(stagedNumRes.stdout) : new Map();

  const untrackedEntries = parsed.entries.filter((e) => e.untracked).slice(0, MAX_UNTRACKED_STATUS_FILES);
  const untrackedStats = new Map();
  await Promise.all(
    untrackedEntries.map(async (entry) => {
      const info = await inspectUntrackedFile(ctx.root, entry.path);
      untrackedStats.set(entry.path, info);
    }),
  );

  let totalAdd = 0;
  let totalDel = 0;
  const files = parsed.entries.map((entry) => {
    let additions = 0;
    let deletions = 0;
    let binary = false;
    if (entry.untracked) {
      const info = untrackedStats.get(entry.path);
      if (info) {
        additions = info.additions;
        binary = info.binary;
      }
    } else {
      const u = unstagedMap.get(entry.path);
      const s = stagedMap.get(entry.path);
      if (u) {
        additions += u.additions;
        deletions += u.deletions;
        binary = binary || u.binary;
      }
      if (s) {
        additions += s.additions;
        deletions += s.deletions;
        binary = binary || s.binary;
      }
    }
    totalAdd += additions;
    totalDel += deletions;
    return {
      path: entry.path,
      ...(entry.origPath ? { origPath: entry.origPath } : {}),
      status: entry.status,
      staged: entry.staged,
      unstaged: entry.unstaged,
      untracked: entry.untracked,
      binary,
      additions,
      deletions,
    };
  });

  return {
    ok: true,
    isGit: true,
    root: ctx.root,
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    clean: files.length === 0,
    files,
    totals: {
      files: files.length,
      additions: totalAdd,
      deletions: totalDel,
    },
  };
}

async function listUntrackedFiles(root, fileFilter = '', env = process.env) {
  const args = ['ls-files', '--others', '--exclude-standard', '-z'];
  if (fileFilter) args.push('--', fileFilter);
  const res = await execGit(args, root, { env });
  if (!res.ok || !res.stdout) return [];
  return res.stdout.split('\0').filter(Boolean);
}

async function resolveDefaultBaseBranch(root, explicitBase, env = process.env) {
  if (explicitBase) {
    return validateGitRef(explicitBase, 'base');
  }
  const sym = await execGit(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], root, { env });
  if (sym.ok && sym.stdout.trim()) {
    const candidate = sym.stdout.trim();
    const shortName = candidate.replace(/^origin\//, '');
    const checkLocal = await execGit(['rev-parse', '--verify', '--quiet', `${shortName}^{commit}`], root, { env });
    if (checkLocal.ok) return shortName;
    const checkRemote = await execGit(['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], root, { env });
    if (checkRemote.ok) return candidate;
  }
  for (const cand of ['main', 'master']) {
    const verify = await execGit(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`], root, { env });
    if (verify.ok) return cand;
  }
  return 'HEAD';
}

async function getCurrentBranchLabel(root, env = process.env) {
  const sym = await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], root, { env });
  if (sym.ok && sym.stdout.trim()) return sym.stdout.trim();
  const shortSha = await execGit(['rev-parse', '--short', 'HEAD'], root, { env });
  return shortSha.ok && shortSha.stdout.trim() ? `(detached:${shortSha.stdout.trim()})` : '(unborn)';
}

/**
 * Full async Git diff inspector across scopes:
 *   'unstaged' | 'staged' | 'all' | 'branch' | 'checkpoint'
 * Synthesizes unified diffs for untracked files, handles spaces/unicode cleanly,
 * never redacts raw patches, and performs byte-safe UTF-8 truncation.
 */
export async function getGitDiff(
  cwd,
  { scope = 'unstaged', file = '', base = '', fromRef = '', toRef = '', maxBytes = MAX_DIFF_BYTES, env = process.env } = {},
) {
  const validScopes = new Set(['unstaged', 'staged', 'all', 'branch', 'checkpoint']);
  const cleanScope = String(scope || 'unstaged').trim().toLowerCase();
  if (!validScopes.has(cleanScope)) {
    throw statusError(400, "scope must be 'unstaged', 'staged', 'all', 'branch', or 'checkpoint'");
  }

  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return {
      ok: false,
      isGit: false,
      scope: cleanScope,
      branch: '',
      files: [],
      diff: '',
      truncated: false,
      error: 'Not a git repository',
    };
  }

  let relFile = '';
  if (file && String(file).trim()) {
    const safe = await resolveSafeRepoPath(ctx.root, file);
    relFile = safe.relPosix;
  }

  const branch = await getCurrentBranchLabel(ctx.root, env);
  const pathSpec = relFile ? ['--', relFile] : [];
  const diffParts = [];
  let includeUntracked = false;
  let excludeFromUntracked = null;

  if (cleanScope === 'unstaged') {
    const d = await execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', ...pathSpec], ctx.root, {
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (d.ok && d.stdout) diffParts.push(d.stdout);
    includeUntracked = true;
  } else if (cleanScope === 'staged') {
    const d = await execGit(['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color', ...pathSpec], ctx.root, {
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (d.ok && d.stdout) diffParts.push(d.stdout);
  } else if (cleanScope === 'all') {
    if (await hasHeadCommit(ctx.root, env)) {
      const d = await execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', 'HEAD', ...pathSpec], ctx.root, {
        env,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (d.ok && d.stdout) diffParts.push(d.stdout);
    } else {
      const [staged, unstaged] = await Promise.all([
        execGit(['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color', ...pathSpec], ctx.root, {
          env,
          maxBuffer: 16 * 1024 * 1024,
        }),
        execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', ...pathSpec], ctx.root, {
          env,
          maxBuffer: 16 * 1024 * 1024,
        }),
      ]);
      if (staged.ok && staged.stdout) diffParts.push(staged.stdout);
      if (unstaged.ok && unstaged.stdout) diffParts.push(unstaged.stdout);
    }
    includeUntracked = true;
  } else if (cleanScope === 'branch') {
    if (await hasHeadCommit(ctx.root, env)) {
      const targetBase = await resolveDefaultBaseBranch(ctx.root, base, env);
      const mb = await execGit(['merge-base', targetBase, 'HEAD'], ctx.root, { env });
      const baseRef = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : targetBase;
      const d = await execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', baseRef, ...pathSpec], ctx.root, {
        env,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (d.ok && d.stdout) diffParts.push(d.stdout);
      includeUntracked = true;
    } else {
      includeUntracked = true;
    }
  } else if (cleanScope === 'checkpoint') {
    const cleanFrom = validateGitRef(fromRef, 'fromRef');
    const cleanTo = toRef && String(toRef).trim() && String(toRef).trim() !== 'WORKTREE'
      ? validateGitRef(toRef, 'toRef')
      : '';
    if (cleanTo) {
      const d = await execGit(
        ['-c', 'core.quotepath=false', 'diff', '--no-color', cleanFrom, cleanTo, ...pathSpec],
        ctx.root,
        { env, maxBuffer: 16 * 1024 * 1024 },
      );
      if (!d.ok) {
        throw statusError(400, `Failed to diff checkpoints: ${(d.stderr || 'invalid ref').trim()}`);
      }
      if (d.stdout) diffParts.push(d.stdout);
    } else {
      // Diff checkpoint ref against current working tree (including newly untracked files not in fromRef)
      const [d, lsTree] = await Promise.all([
        execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', cleanFrom, ...pathSpec], ctx.root, {
          env,
          maxBuffer: 16 * 1024 * 1024,
        }),
        execGit(['ls-tree', '-r', '--name-only', '-z', cleanFrom], ctx.root, { env }),
      ]);
      if (!d.ok) {
        throw statusError(400, `Failed to diff checkpoint '${cleanFrom}': ${(d.stderr || 'invalid ref').trim()}`);
      }
      if (d.stdout) diffParts.push(d.stdout);
      includeUntracked = true;
      excludeFromUntracked = new Set((lsTree.ok && lsTree.stdout ? lsTree.stdout : '').split('\0').filter(Boolean));
    }
  }

  if (includeUntracked) {
    const untracked = await listUntrackedFiles(ctx.root, relFile, env);
    let synthBudget = Math.max(maxBytes * 2, MAX_DIFF_BYTES);
    for (const uPath of untracked) {
      if (excludeFromUntracked && excludeFromUntracked.has(uPath)) continue;
      if (synthBudget <= 0) break;
      const synth = await synthesizeUntrackedDiff(ctx.root, uPath, { maxBytes: synthBudget });
      if (synth.rawDiff) {
        diffParts.push(synth.rawDiff);
        synthBudget -= Buffer.byteLength(synth.rawDiff, 'utf8');
      }
    }
  }

  const combined = diffParts
    .map((p) => String(p || ''))
    .filter(Boolean)
    .join('\n')
    .replace(/\n{2,}diff --git /g, '\ndiff --git ');

  const files = parseUnifiedDiff(combined);
  const { text: boundedDiff, truncated } = truncateUtf8Bytes(combined, maxBytes);

  return {
    ok: true,
    scope: cleanScope,
    branch,
    files,
    diff: boundedDiff,
    truncated,
  };
}

// ---------------- Git Write & Branch Operations ----------------

async function validateFileList(root, files) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (const f of files) {
    const safe = await resolveSafeRepoPath(root, f);
    if (!seen.has(safe.relPosix)) {
      seen.add(safe.relPosix);
      out.push(safe);
    }
  }
  return out;
}

export async function stageFiles(cwd, files = [], { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const validated = await validateFileList(ctx.root, files);
  const args = validated.length ? ['add', '--', ...validated.map((v) => v.relPosix)] : ['add', '-A'];
  const res = await execGit(args, ctx.root, { env });
  if (!res.ok) {
    throw statusError(500, `git add failed: ${(res.stderr || res.stdout || 'unknown error').trim()}`);
  }
  return { ok: true, staged: validated.length ? validated.map((v) => v.relPosix) : ['*'] };
}

export async function unstageFiles(cwd, files = [], { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const validated = await validateFileList(ctx.root, files);
  const headExists = await hasHeadCommit(ctx.root, env);
  let args;
  if (headExists) {
    args = validated.length ? ['reset', 'HEAD', '--', ...validated.map((v) => v.relPosix)] : ['reset', 'HEAD', '--'];
  } else {
    args = validated.length
      ? ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...validated.map((v) => v.relPosix)]
      : ['rm', '--cached', '-r', '--ignore-unmatch', '--', '.'];
  }
  const res = await execGit(args, ctx.root, { env });
  if (!res.ok) {
    throw statusError(500, `git unstage failed: ${(res.stderr || res.stdout || 'unknown error').trim()}`);
  }
  return { ok: true, unstaged: validated.length ? validated.map((v) => v.relPosix) : ['*'] };
}

export async function discardFiles(cwd, files = [], { includeUntracked = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const validated = await validateFileList(ctx.root, files);
  const headExists = await hasHeadCommit(ctx.root, env);
  const discarded = [];
  const removedUntracked = [];
  const skippedUntracked = [];

  if (validated.length === 0) {
    if (headExists) {
      const res = await execGit(['checkout', '--', '.'], ctx.root, { env });
      if (!res.ok) {
        throw statusError(500, `git checkout failed: ${(res.stderr || res.stdout || 'unknown error').trim()}`);
      }
      discarded.push('*');
    }
    if (includeUntracked) {
      const untracked = await listUntrackedFiles(ctx.root, '', env);
      const cleanRes = await execGit(['clean', '-fd'], ctx.root, { env });
      if (!cleanRes.ok) {
        throw statusError(500, `git clean failed: ${(cleanRes.stderr || cleanRes.stdout || 'unknown error').trim()}`);
      }
      removedUntracked.push(...untracked);
    }
    return { ok: true, discarded, removedUntracked, skippedUntracked };
  }

  const untrackedSet = new Set(await listUntrackedFiles(ctx.root, '', env));
  const stagedAddedRes = await execGit(['diff', '--cached', '--name-only', '--diff-filter=A', '-z'], ctx.root, { env });
  const stagedAddedSet = new Set(
    stagedAddedRes.ok && stagedAddedRes.stdout ? stagedAddedRes.stdout.split('\0').filter(Boolean) : [],
  );
  const trackedPaths = [];
  const stagedAddedPaths = [];
  for (const item of validated) {
    if (untrackedSet.has(item.relPosix)) {
      if (includeUntracked) {
        await fs.rm(item.abs, { recursive: true, force: true });
        removedUntracked.push(item.relPosix);
      } else {
        skippedUntracked.push(item.relPosix);
      }
    } else if (stagedAddedSet.has(item.relPosix)) {
      stagedAddedPaths.push(item);
    } else {
      trackedPaths.push(item);
    }
  }

  if (stagedAddedPaths.length > 0) {
    const addedRels = stagedAddedPaths.map((t) => t.relPosix);
    const rmArgs = includeUntracked ? ['rm', '-f', '--', ...addedRels] : ['rm', '--cached', '-f', '--', ...addedRels];
    const rmRes = await execGit(rmArgs, ctx.root, { env });
    if (!rmRes.ok) {
      throw statusError(500, `git discard failed: ${(rmRes.stderr || 'unknown error').trim()}`);
    }
    if (includeUntracked) {
      removedUntracked.push(...addedRels);
    } else {
      discarded.push(...addedRels);
    }
  }

  if (trackedPaths.length > 0) {
    const rels = trackedPaths.map((t) => t.relPosix);
    const res = await execGit(['checkout', '--', ...rels], ctx.root, { env });
    if (!res.ok && headExists) {
      const fallback = await execGit(['checkout', 'HEAD', '--', ...rels], ctx.root, { env });
      if (!fallback.ok) {
        throw statusError(500, `git discard failed: ${(fallback.stderr || res.stderr || 'unknown error').trim()}`);
      }
    } else if (!res.ok) {
      throw statusError(500, `git discard failed: ${(res.stderr || 'unknown error').trim()}`);
    }
    discarded.push(...rels);
  }

  return { ok: true, discarded, removedUntracked, skippedUntracked };
}

export async function commitChanges(cwd, { message = '', amend = false, stageAll = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const msg = String(message ?? '').trim();
  if (msg.includes('\0') || msg.length > 16_384) {
    throw statusError(400, 'Invalid commit message');
  }
  if (!msg && !amend) {
    throw statusError(400, 'Commit message is required');
  }
  if (stageAll) {
    const addRes = await execGit(['add', '-A'], ctx.root, { env });
    if (!addRes.ok) {
      throw statusError(500, `git add -A failed: ${(addRes.stderr || 'unknown error').trim()}`);
    }
  }
  const args = ['commit'];
  if (amend) args.push('--amend');
  if (msg) {
    args.push('-m', msg);
  } else {
    args.push('--no-edit');
  }
  const res = await execGit(args, ctx.root, { env });
  if (!res.ok) {
    const errText = (res.stderr || res.stdout || 'git commit failed').trim();
    const code = /nothing to commit|no changes added/i.test(errText) ? 409 : 500;
    throw statusError(code, errText);
  }
  const oidRes = await execGit(['rev-parse', 'HEAD'], ctx.root, { env });
  const oid = oidRes.ok ? oidRes.stdout.trim() : '';
  return {
    ok: true,
    commit: oid,
    shortOid: oid.slice(0, 12),
    message: msg,
    amended: Boolean(amend),
    output: (res.stdout || '').trim().slice(0, 600),
  };
}

export async function pushBranch(
  cwd,
  { remote = 'origin', setUpstream = true, branch = '', force = false, env = process.env } = {},
) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanRemote = String(remote || 'origin').trim();
  if (!REMOTE_RE.test(cleanRemote)) {
    throw statusError(400, 'Invalid git remote name');
  }
  let targetBranch = branch ? validateBranchName(branch, 'branch') : '';
  if (!targetBranch) {
    const sym = await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx.root, { env });
    if (!sym.ok || !sym.stdout.trim()) {
      throw statusError(400, 'Cannot push a detached HEAD without specifying a branch');
    }
    targetBranch = sym.stdout.trim();
  }
  const args = ['push'];
  if (setUpstream) args.push('-u');
  if (force) args.push('--force-with-lease');
  args.push('--', cleanRemote, targetBranch);

  const res = await execGit(args, ctx.root, { env, timeout: 60_000 });
  if (!res.ok) {
    return {
      ok: false,
      remote: cleanRemote,
      branch: targetBranch,
      error: (res.stderr || res.stdout || 'git push failed').trim().slice(0, 1000),
    };
  }
  return {
    ok: true,
    remote: cleanRemote,
    branch: targetBranch,
    output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 1000),
  };
}

export async function pullBranch(cwd, { remote = '', rebase = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanRemote = String(remote || '').trim();
  if (cleanRemote && !REMOTE_RE.test(cleanRemote)) {
    throw statusError(400, 'Invalid git remote name');
  }
  const args = ['pull', rebase ? '--rebase' : '--no-edit'];
  if (cleanRemote) args.push('--', cleanRemote);

  const res = await execGit(args, ctx.root, { env, timeout: 60_000 });
  if (!res.ok) {
    return {
      ok: false,
      error: (res.stderr || res.stdout || 'git pull failed').trim().slice(0, 1000),
    };
  }
  return {
    ok: true,
    output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 1000),
  };
}

export async function listBranches(cwd, { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const res = await execGit(
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(HEAD)%00%(refname)%00%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:iso-strict)',
      'refs/heads',
      'refs/remotes',
    ],
    ctx.root,
    { env },
  );
  if (!res.ok) {
    throw statusError(500, `Failed to list branches: ${(res.stderr || 'unknown error').trim()}`);
  }
  let current = '';
  const local = [];
  const remote = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\0');
    if (parts.length < 4) continue;
    const [headMark, fullRef, shortName, oid, upstream = '', track = '', updatedAt = ''] = parts;
    const isCurrent = headMark.trim() === '*';
    const isRemote = fullRef.startsWith('refs/remotes/');
    if (isRemote && shortName.endsWith('/HEAD')) continue;
    if (isCurrent) current = shortName;
    const item = {
      name: shortName,
      ref: fullRef,
      oid,
      current: isCurrent,
      remote: isRemote,
      upstream,
      track,
      updatedAt,
    };
    if (isRemote) remote.push(item);
    else local.push(item);
  }
  if (!current) {
    const sym = await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx.root, { env });
    if (sym.ok && sym.stdout.trim()) current = sym.stdout.trim();
  }
  return {
    ok: true,
    current,
    local,
    remote,
    branches: [...local, ...remote],
  };
}

export async function checkoutBranch(cwd, { branch, create = false, base = '', env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanBranch = validateBranchName(branch, 'branch');
  const cleanBase = base && String(base).trim() ? validateGitRef(base, 'base') : '';

  const args = create
    ? ['checkout', '-b', cleanBranch, ...(cleanBase ? [cleanBase] : [])]
    : ['checkout', cleanBranch];
  const res = await execGit(args, ctx.root, { env });
  if (!res.ok) {
    const errText = (res.stderr || res.stdout || 'git checkout failed').trim();
    const code = /already exists|would be overwritten|local changes/i.test(errText) ? 409 : 400;
    throw statusError(code, errText);
  }
  return {
    ok: true,
    branch: cleanBranch,
    created: Boolean(create),
    output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 600),
  };
}

// ---------------- GitHub PR & CI Operations via gh CLI ----------------

function summarizeStatusChecks(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const item of list) {
    const conclusion = String(item?.conclusion || item?.state || '').toUpperCase();
    const status = String(item?.status || '').toUpperCase();
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) {
      passed += 1;
    } else if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STALE'].includes(conclusion)) {
      failed += 1;
    } else if (
      ['PENDING', 'EXPECTED', 'IN_PROGRESS', 'QUEUED', 'REQUESTED', 'WAITING'].includes(conclusion) ||
      ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED'].includes(status)
    ) {
      pending += 1;
    } else {
      pending += 1;
    }
  }
  const state = failed > 0 ? 'fail' : pending > 0 ? 'pending' : passed > 0 ? 'pass' : 'none';
  return { total: list.length, passed, failed, pending, state };
}

export async function getPrStatus(cwd, { env = process.env, ghBin = 'gh' } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: false, isGit: false, ghMissing: false, error: 'Not a git repository' };
  }
  const fields = 'number,title,url,state,isDraft,mergeable,reviewDecision,headRefName,baseRefName,statusCheckRollup';
  const res = await execGh(['pr', 'view', '--json', fields], ctx.root, { env, ghBin });
  if (res.ghMissing) {
    return { ok: false, ghMissing: true, error: 'GitHub CLI (gh) is not installed or not on PATH' };
  }
  if (!res.ok) {
    const msg = (res.stderr || res.stdout || '').trim();
    if (/no pull requests found|could not find a pull request/i.test(msg)) {
      return {
        ok: true,
        hasPr: false,
        pr: null,
        checks: { total: 0, passed: 0, failed: 0, pending: 0, state: 'none' },
      };
    }
    return { ok: false, ghMissing: false, error: msg || 'gh pr view failed' };
  }
  try {
    const pr = JSON.parse(res.stdout);
    const checks = summarizeStatusChecks(pr.statusCheckRollup);
    return { ok: true, hasPr: true, pr, checks };
  } catch (err) {
    return { ok: false, ghMissing: false, error: `Failed to parse gh output: ${err.message}` };
  }
}

// Read only locally known branch refs. No fetch, model call, diff contents or commit bodies.
export async function getPrDraft(cwd, { base = '', env = process.env } = {}) {
  const { root } = await requireGitRoot(cwd, env);
  const git = (args) => execGit(args, root, { env });
  let target = String(base).trim();
  if (!target) {
    const sym = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    const ref = sym.stdout.trim();
    if (!sym.ok || !ref.startsWith('refs/remotes/origin/')) {
      throw statusError(400, 'Enter a base branch. Git has no local record of the default branch for origin.');
    }
    target = ref.slice('refs/remotes/origin/'.length);
  }
  target = validateBranchName(target, 'base');
  const branch = await getCurrentBranchLabel(root, env);
  if (branch === target) throw statusError(400, 'Choose a different base branch from the source branch.');
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (!head.ok) throw statusError(400, 'Commit your changes before drafting a pull request.');
  const oid = head.stdout.trim();
  for (const ref of [`refs/remotes/origin/${target}`, `refs/heads/${target}`]) {
    const baseCommit = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!baseCommit.ok) continue;
    const log = await git(['log', '--no-show-signature', '--format=%s', '-z', '-21', `${baseCommit.stdout.trim()}..${oid}`]);
    if (!log.ok) throw statusError(400, 'Could not read the local commit history for these branches.');
    const subjects = log.stdout.split('\0').map((s) => s.trim().slice(0, 240)).filter(Boolean);
    if (!subjects.length) throw statusError(400, 'No committed changes ahead of that base. Commit your work or choose another branch.');
    const lines = subjects.slice(0, 20).map((s) => `- ${s}`);
    return {
      ok: true, branch, base: target, head: oid,
      source: ref.replace(/^refs\/(heads|remotes)\//, ''),
      title: subjects[0].slice(0, 160),
      body: [subjects.length > 20 ? '## Latest 20 commits' : '## Changes', '', ...lines].join('\n'),
    };
  }
  throw statusError(400, 'Base branch not found locally. Check its name or fetch it first.');
}

export async function createPr(cwd, {
  title, body = '', base = '', draft = false, expectedBranch = '', expectedHead = '', env = process.env, ghBin = 'gh',
} = {}) {
  const ctx = await requireGitRoot(cwd, env);
  if (expectedBranch && (await getCurrentBranchLabel(ctx.root, env)) !== expectedBranch) {
    throw statusError(409, 'The current branch changed. Refresh the diff and review the source branch before creating a pull request.');
  }
  if (expectedHead) {
    const head = await execGit(['rev-parse', '--verify', 'HEAD'], ctx.root, { env });
    if (!head.ok || head.stdout.trim() !== expectedHead) {
      throw statusError(409, 'The source commit changed. Review the new commits and update your draft.');
    }
  }
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle || cleanTitle.length > 256 || /[\0\r\n]/.test(cleanTitle)) {
    throw statusError(400, 'PR title is required (single line, <= 256 chars)');
  }
  const cleanBase = base && String(base).trim() ? validateBranchName(base, 'base') : '';
  const args = ['pr', 'create', '--title', cleanTitle, '--body', String(body ?? '')];
  if (cleanBase) args.push('--base', cleanBase);
  if (draft) args.push('--draft');

  const res = await execGh(args, ctx.root, { env, timeout: 45_000, ghBin });
  if (res.ghMissing) {
    return { ok: false, ghMissing: true, error: 'GitHub CLI (gh) is not installed or not on PATH' };
  }
  if (!res.ok) {
    return {
      ok: false,
      ghMissing: false,
      error: (res.stderr || res.stdout || 'gh pr create failed').trim().slice(0, 1000),
    };
  }
  const out = `${res.stdout}\n${res.stderr}`.trim();
  const urlMatch = /https?:\/\/[^\s]+/i.exec(out);
  return {
    ok: true,
    url: urlMatch ? urlMatch[0] : '',
    output: out.slice(0, 1000),
  };
}

const GH_ISSUE_STATES = new Set(['open', 'closed', 'all']);
const GH_PR_STATES = new Set(['open', 'closed', 'merged', 'all']);
const GH_FAILED_CHECK_VERDICTS = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED']);

function clampGhLimit(rawLimit, fallback = 25) {
  const n = Number(rawLimit);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(50, Math.floor(n)));
}

function normalizeGhAuthor(author) {
  if (!author) return '';
  if (typeof author === 'string') return author.trim();
  return String(author.login || author.name || '').trim();
}

function classifyGhUnavailableReason(res, fallback = 'GitHub CLI unavailable') {
  if (res?.ghMissing) {
    return 'GitHub CLI (gh) is not installed or not on PATH';
  }
  const raw = `${res?.stderr || ''}\n${res?.stdout || ''}`.trim();
  if (/not logged into any github hosts|gh auth login|to get started with github cli|authentication/i.test(raw)) {
    return 'GitHub CLI is not authenticated (run gh auth login)';
  }
  if (/not a git repository|none of the git remotes|no git remotes|could not resolve to a repository/i.test(raw)) {
    return 'Repository is not linked to a GitHub remote';
  }
  return (raw || fallback).replace(/\s+/g, ' ').slice(0, 300);
}

export async function listGitHubIssues(cwd, { state = 'open', limit = 25, env = process.env, ghBin = 'gh' } = {}) {
  const cleanState = String(state || 'open').trim().toLowerCase();
  if (!GH_ISSUE_STATES.has(cleanState)) {
    throw statusError(400, "state must be 'open', 'closed', or 'all'");
  }
  const cleanLimit = clampGhLimit(limit, 25);

  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: true, available: false, reason: 'Not a git repository', issues: [] };
  }

  const fields = 'number,title,state,labels,author,updatedAt,url,body';
  const res = await execGh(
    ['issue', 'list', '--state', cleanState, '--limit', String(cleanLimit), '--json', fields],
    ctx.root,
    { env, ghBin },
  );
  if (!res.ok) {
    return {
      ok: true,
      available: false,
      reason: classifyGhUnavailableReason(res, 'gh issue list unavailable'),
      issues: [],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(res.stdout || '[]');
  } catch {
    return { ok: true, available: false, reason: 'Failed to parse gh issue list output', issues: [] };
  }
  if (!Array.isArray(parsed)) {
    return { ok: true, available: false, reason: 'Unexpected gh issue list output', issues: [] };
  }

  const issues = parsed.map((item) => ({
    number: Number(item?.number) || 0,
    title: String(item?.title || '').trim(),
    state: String(item?.state || '').trim(),
    labels: Array.isArray(item?.labels)
      ? item.labels.map((l) => (typeof l === 'string' ? l.trim() : String(l?.name || '').trim())).filter(Boolean)
      : [],
    author: normalizeGhAuthor(item?.author),
    updatedAt: String(item?.updatedAt || '').trim(),
    url: String(item?.url || '').trim(),
    body: String(item?.body || '').slice(0, 2000),
  }));

  return { ok: true, available: true, issues };
}

export async function listGitHubPrs(cwd, { state = 'open', limit = 25, env = process.env, ghBin = 'gh' } = {}) {
  const cleanState = String(state || 'open').trim().toLowerCase();
  if (!GH_PR_STATES.has(cleanState)) {
    throw statusError(400, "state must be 'open', 'closed', 'merged', or 'all'");
  }
  const cleanLimit = clampGhLimit(limit, 25);

  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: true, available: false, reason: 'Not a git repository', prs: [] };
  }

  const fields = 'number,title,state,headRefName,baseRefName,author,updatedAt,url,isDraft,reviewDecision,statusCheckRollup';
  const res = await execGh(
    ['pr', 'list', '--state', cleanState, '--limit', String(cleanLimit), '--json', fields],
    ctx.root,
    { env, ghBin },
  );
  if (!res.ok) {
    return {
      ok: true,
      available: false,
      reason: classifyGhUnavailableReason(res, 'gh pr list unavailable'),
      prs: [],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(res.stdout || '[]');
  } catch {
    return { ok: true, available: false, reason: 'Failed to parse gh pr list output', prs: [] };
  }
  if (!Array.isArray(parsed)) {
    return { ok: true, available: false, reason: 'Unexpected gh pr list output', prs: [] };
  }

  const prs = parsed.map((item) => {
    const rollup = Array.isArray(item?.statusCheckRollup) ? item.statusCheckRollup : [];
    let failedChecksCount = 0;
    for (const chk of rollup) {
      const verdict = String(chk?.conclusion || chk?.state || '').toUpperCase();
      if (GH_FAILED_CHECK_VERDICTS.has(verdict)) {
        failedChecksCount += 1;
      }
    }
    const checks = summarizeStatusChecks(rollup);
    return {
      number: Number(item?.number) || 0,
      title: String(item?.title || '').trim(),
      state: String(item?.state || '').trim(),
      headRefName: String(item?.headRefName || '').trim(),
      baseRefName: String(item?.baseRefName || '').trim(),
      author: normalizeGhAuthor(item?.author),
      updatedAt: String(item?.updatedAt || '').trim(),
      url: String(item?.url || '').trim(),
      isDraft: Boolean(item?.isDraft),
      reviewDecision: String(item?.reviewDecision || '').trim(),
      failedChecksCount,
      checks,
    };
  });

  return { ok: true, available: true, prs };
}

// The Issues & PRs drawer requests line-level discussions only when someone
// opens a review. Ordinary list refreshes and older clients stay single-call.
const THREADS_QUERY = `query($owner:String!, $repo:String!, $num:Int!) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$num) {
      url headRefOid
      reviewThreads(last:50) {
        pageInfo { hasPreviousPage }
        nodes {
          isResolved isOutdated path line
          comments(last:3) {
            pageInfo { hasPreviousPage }
            nodes { author { login } body url }
          }
        }
      }
    }
  }
}`;

async function preparePrReview(root, pr, head, checks, comments, options) {
  const items = checks.map((c) => ({ kind: 'check', label: c.name, detail: c.state, link: c.link }));
  const result = await execGh(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}',
    '-F', 'num=' + pr.number, '-f', 'query=' + THREADS_QUERY], root, options);
  let remote;
  if (result.ok) {
    try {
      const response = JSON.parse(result.stdout);
      if (!response.errors?.length) remote = response.data?.repository?.pullRequest;
    } catch { /* Keep checks and top-level comments available if the response is incomplete. */ }
  }
  const warnings = [];
  const threads = remote?.reviewThreads;
  if (!Array.isArray(threads?.nodes)) {
    warnings.push('Could not load inline discussions. Only checks and general comments are shown.');
  } else {
    if (remote.url !== pr.url || !head || remote.headRefOid !== head) {
      throw statusError(409, 'The PR changed while loading the review. Open it again to refresh.');
    }
    if (threads.pageInfo?.hasPreviousPage) warnings.push('Only the latest 50 inline discussions were checked.');
    for (const thread of threads.nodes) {
      if (!thread || thread.isResolved !== false || thread.isOutdated !== false) continue;
      const messages = (thread.comments?.nodes || []).filter((m) => m?.body?.trim());
      if (!messages.length) continue;
      const lines = messages.map((m) => (m.author?.login || 'reviewer') + ': ' + m.body.trim());
      if (thread.comments.pageInfo?.hasPreviousPage) lines.unshift('[Earlier replies omitted]');
      items.push({ kind: 'thread', label: thread.path + (thread.line ? ':' + thread.line : ''),
        detail: lines.join('\n'), link: messages.at(-1).url });
    }
  }
  for (const c of comments.slice().reverse()) {
    items.push({ kind: 'comment', label: c.author + ' · ' + c.state, detail: c.body });
  }
  const header = [`PR #${pr.number} · ${pr.title}`, pr.url, [pr.headRefName, head].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
  const id = crypto.createHash('sha256').update(JSON.stringify([header, items, warnings])).digest('hex');
  for (const item of items) {
    if (item.detail.length > 2000) item.detail = item.detail.slice(0, 2000) + '… [excerpt]';
  }
  return { header, items, warnings, id };
}

export async function getPrFeedback(cwd, prNumber, { env = process.env, ghBin = 'gh', review = false } = {}) {
  const rawNum = typeof prNumber === 'number' ? String(prNumber) : String(prNumber ?? '').trim();
  if (!/^[1-9]\d{0,6}$/.test(rawNum)) {
    throw statusError(400, 'prNumber must be a positive integer between 1 and 9999999');
  }
  const num = Number(rawNum);
  if (!Number.isSafeInteger(num) || num < 1 || num > 9_999_999) {
    throw statusError(400, 'prNumber must be a positive integer between 1 and 9999999');
  }

  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return {
      ok: false,
      available: false,
      reason: 'Not a git repository',
      pr: null,
      failedChecks: [],
      reviewComments: [],
      summaryMarkdown: '',
    };
  }

  const fields = 'number,title,url,headRefName,baseRefName,statusCheckRollup,comments,reviews' + (review ? ',headRefOid' : '');
  const res = await execGh(['pr', 'view', String(num), '--json', fields], ctx.root, { env, ghBin });
  if (!res.ok) {
    return {
      ok: false,
      available: false,
      ghMissing: Boolean(res.ghMissing),
      reason: classifyGhUnavailableReason(res, `gh pr view #${num} failed`),
      pr: null,
      failedChecks: [],
      reviewComments: [],
      summaryMarkdown: '',
    };
  }

  let raw;
  try {
    raw = JSON.parse(res.stdout || '{}');
  } catch {
    return {
      ok: false,
      available: false,
      reason: 'Failed to parse gh pr view output',
      pr: null,
      failedChecks: [],
      reviewComments: [],
      summaryMarkdown: '',
    };
  }

  const rollup = Array.isArray(raw?.statusCheckRollup) ? raw.statusCheckRollup : [];
  const failedChecks = [];
  for (const chk of rollup) {
    const verdict = String(chk?.conclusion || chk?.state || '').toUpperCase();
    if (!GH_FAILED_CHECK_VERDICTS.has(verdict)) continue;
    failedChecks.push({
      name: String(chk?.name || chk?.context || chk?.workflowName || 'check').trim(),
      state: verdict,
      link: String(chk?.detailsUrl || chk?.targetUrl || chk?.url || '').trim(),
    });
  }

  const reviewComments = [];
  for (const rev of Array.isArray(raw?.reviews) ? raw.reviews : []) {
    const body = String(rev?.body || '').trim();
    if (!body) continue;
    reviewComments.push({
      author: normalizeGhAuthor(rev?.author) || 'reviewer',
      body: review ? body : body.slice(0, 2000),
      createdAt: String(rev?.submittedAt || rev?.createdAt || '').trim(),
      state: String(rev?.state || 'COMMENTED').trim(),
    });
  }
  for (const com of Array.isArray(raw?.comments) ? raw.comments : []) {
    const body = String(com?.body || '').trim();
    if (!body) continue;
    reviewComments.push({
      author: normalizeGhAuthor(com?.author) || 'commenter',
      body: review ? body : body.slice(0, 2000),
      createdAt: String(com?.createdAt || '').trim(),
      state: 'COMMENT',
    });
  }
  reviewComments.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const pr = {
    number: Number(raw?.number) || num,
    title: String(raw?.title || '').trim(),
    url: String(raw?.url || '').trim(),
    headRefName: String(raw?.headRefName || '').trim(),
    baseRefName: String(raw?.baseRefName || '').trim(),
    checks: summarizeStatusChecks(rollup),
  };

  if (review) {
    if (pr.number !== num) throw statusError(409, 'GitHub returned a different pull request. Refresh and try again.');
    const selection = await preparePrReview(ctx.root, pr, raw.headRefOid, failedChecks, reviewComments, { env, ghBin });
    return { ok: true, available: true, pr, review: selection };
  }

  const mdLines = [];
  const branchInfo = pr.headRefName && pr.baseRefName ? ` (\`${pr.headRefName}\` -> \`${pr.baseRefName}\`)` : '';
  const heading = pr.url ? `[PR #${pr.number}: ${pr.title}](${pr.url})` : `PR #${pr.number}: ${pr.title}`;
  mdLines.push(`### ${heading}${branchInfo}`);

  if (failedChecks.length > 0) {
    mdLines.push('', `**Failing CI Checks (${failedChecks.length})**`);
    for (const chk of failedChecks.slice(0, 15)) {
      const label = chk.link ? `[${chk.name}](${chk.link})` : chk.name;
      mdLines.push(`- ${label}: \`${chk.state}\``);
    }
    if (failedChecks.length > 15) {
      mdLines.push(`- ...and ${failedChecks.length - 15} more failing check(s)`);
    }
  } else {
    mdLines.push('', 'No failing CI checks.');
  }

  if (reviewComments.length > 0) {
    mdLines.push('', `**Review Comments (${reviewComments.length})**`);
    for (const rc of reviewComments.slice(0, 15)) {
      const snippet = rc.body.replace(/\s+/g, ' ').slice(0, 400);
      const tag = rc.state ? ` [${rc.state}]` : '';
      mdLines.push(`- **${rc.author}**${tag}: ${snippet}`);
    }
    if (reviewComments.length > 15) {
      mdLines.push(`- ...and ${reviewComments.length - 15} more comment(s)`);
    }
  } else {
    mdLines.push('', 'No review comments.');
  }

  return {
    ok: true,
    available: true,
    pr,
    failedChecks,
    reviewComments,
    summaryMarkdown: mdLines.join('\n'),
  };
}

// ---------------- Async Hidden-Ref Git Checkpoints ----------------

/**
 * Capture a complete snapshot of the working tree (including untracked files) to a hidden git ref
 * (`refs/agent-hub/checkpoints/<channel>/<runId>`) using a temporary GIT_INDEX_FILE in os.tmpdir().
 * Never mutates the repository's real index or working tree.
 */
export async function createCheckpoint(
  cwd,
  { channel = 'general', runId = '', label = '', meta = {}, env = process.env } = {},
) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: false, isGit: false, error: 'Not a git repository' };
  }

  const sanChannel = sanitizeCheckpointSegment(channel, 'general');
  const rawRunId = String(runId || '').trim() || `cp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const sanRunId = sanitizeCheckpointSegment(rawRunId, `cp-${Date.now()}`);
  const ref = `${CHECKPOINT_REF_PREFIX}${sanChannel}/${sanRunId}`;
  const cleanLabel = String(label || '').replace(/[\0\r\n]+/g, ' ').trim().slice(0, 200);
  const createdAt = new Date().toISOString();

  const tmpIndex = path.join(os.tmpdir(), `ahub-cp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.idx`);
  const indexEnv = {
    ...env,
    GIT_INDEX_FILE: tmpIndex,
    GIT_AUTHOR_NAME: env.GIT_AUTHOR_NAME || 'Agent Hub',
    GIT_AUTHOR_EMAIL: env.GIT_AUTHOR_EMAIL || 'checkpoint@agent-hub.local',
    GIT_COMMITTER_NAME: env.GIT_COMMITTER_NAME || 'Agent Hub',
    GIT_COMMITTER_EMAIL: env.GIT_COMMITTER_EMAIL || 'checkpoint@agent-hub.local',
  };

  try {
    const headRes = await execGit(['rev-parse', '--verify', '--quiet', 'HEAD'], ctx.root, { env });
    const headOid = headRes.ok ? headRes.stdout.trim() : '';

    if (headOid) {
      const readTree = await execGit(['read-tree', headOid], ctx.root, { env: indexEnv });
      if (!readTree.ok) {
        throw statusError(500, `Checkpoint read-tree failed: ${(readTree.stderr || 'unknown error').trim()}`);
      }
    }

    const addAll = await execGit(['add', '-A'], ctx.root, { env: indexEnv });
    if (!addAll.ok) {
      throw statusError(500, `Checkpoint git add -A failed: ${(addAll.stderr || 'unknown error').trim()}`);
    }

    const writeTree = await execGit(['write-tree'], ctx.root, { env: indexEnv });
    if (!writeTree.ok || !writeTree.stdout.trim()) {
      throw statusError(500, `Checkpoint write-tree failed: ${(writeTree.stderr || 'unknown error').trim()}`);
    }
    const treeOid = writeTree.stdout.trim();

    const payload = {
      channel: sanChannel,
      runId: sanRunId,
      label: cleanLabel,
      createdAt,
      head: headOid || null,
      meta: meta && typeof meta === 'object' ? meta : {},
    };
    const commitMsg = `agent-hub checkpoint: ${cleanLabel || sanRunId}\n\n${JSON.stringify(payload)}\n`;
    const commitArgs = ['commit-tree', treeOid];
    if (headOid) commitArgs.push('-p', headOid);

    const commitRes = await execGitStdin(commitArgs, commitMsg, ctx.root, { env: indexEnv });
    if (!commitRes.ok || !commitRes.stdout.trim()) {
      throw statusError(500, `Checkpoint commit-tree failed: ${(commitRes.stderr || 'unknown error').trim()}`);
    }
    const commitOid = commitRes.stdout.trim();

    const upd = await execGit(['update-ref', ref, commitOid], ctx.root, { env });
    if (!upd.ok) {
      throw statusError(500, `Checkpoint update-ref failed: ${(upd.stderr || 'unknown error').trim()}`);
    }

    return {
      ok: true,
      ref,
      oid: commitOid,
      tree: treeOid,
      head: payload.head,
      channel: sanChannel,
      runId: sanRunId,
      label: cleanLabel,
      createdAt,
      meta: payload.meta,
    };
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {});
    await fs.rm(`${tmpIndex}.lock`, { force: true }).catch(() => {});
  }
}

/**
 * List hidden-ref checkpoints newest-first (optionally filtered by channel).
 */
export async function listCheckpoints(cwd, channel = '', { limit = 100, env = process.env } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: true, isGit: false, checkpoints: [] };
  }
  const sanChannel = channel && String(channel).trim() ? sanitizeCheckpointSegment(channel, '') : '';
  const prefix = sanChannel ? `${CHECKPOINT_REF_PREFIX}${sanChannel}/` : CHECKPOINT_REF_PREFIX;
  const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));

  const res = await execGit(
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%00%(objectname)%00%(tree)%00%(committerdate:iso-strict)%00%(subject)%00%(contents:body)%1e',
      prefix,
    ],
    ctx.root,
    { env },
  );
  if (!res.ok) {
    return { ok: false, isGit: true, checkpoints: [], error: (res.stderr || 'for-each-ref failed').trim() };
  }

  const checkpoints = [];
  for (const rawRec of res.stdout.split('\x1e')) {
    const rec = rawRec.replace(/^\r?\n+/, '');
    if (!rec) continue;
    const parts = rec.split('\0');
    if (parts.length < 4) continue;
    const [ref, oid, tree, committerDate, subject = '', body = ''] = parts;
    if (!ref.startsWith(CHECKPOINT_REF_PREFIX)) continue;
    const rel = ref.slice(CHECKPOINT_REF_PREFIX.length);
    const slashIdx = rel.indexOf('/');
    const refChannel = slashIdx === -1 ? rel : rel.slice(0, slashIdx);
    const refRunId = slashIdx === -1 ? '' : rel.slice(slashIdx + 1);

    let parsedMeta = null;
    if (body && body.trim()) {
      try {
        parsedMeta = JSON.parse(body.trim());
      } catch {
        parsedMeta = null;
      }
    }

    checkpoints.push({
      ref,
      oid,
      tree,
      channel: parsedMeta?.channel || refChannel,
      runId: parsedMeta?.runId || refRunId,
      label: parsedMeta?.label ?? subject.replace(/^agent-hub checkpoint:\s*/i, ''),
      createdAt: parsedMeta?.createdAt || committerDate,
      ...(parsedMeta?.meta ? { meta: parsedMeta.meta } : {}),
    });
    if (checkpoints.length >= maxItems) break;
  }

  return { ok: true, isGit: true, checkpoints };
}

/**
 * Diff two checkpoint refs (or a checkpoint ref against the current working tree when `toRef` is omitted).
 */
export async function diffCheckpoint(cwd, fromRef, toRef = '', opts = {}) {
  const cleanFrom = validateGitRef(fromRef, 'fromRef');
  const cleanTo = toRef && String(toRef).trim() ? validateGitRef(toRef, 'toRef') : '';
  return getGitDiff(cwd, { ...opts, scope: 'checkpoint', fromRef: cleanFrom, toRef: cleanTo });
}

async function pruneEmptyParents(fileAbs, stopRoot) {
  const stopNorm = normPathCompare(stopRoot);
  let dir = path.dirname(fileAbs);
  for (let i = 0; i < 32; i++) {
    if (normPathCompare(dir) === stopNorm) break;
    const rel = path.relative(stopRoot, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) break;
    try {
      const entries = await fs.readdir(dir);
      if (entries.length > 0) break;
      await fs.rmdir(dir);
      dir = path.dirname(dir);
    } catch {
      break;
    }
  }
}

/**
 * Rewind a worktree cleanly to a saved checkpoint ref.
 * Safety-gated to isolated git worktrees (`.git` is a file) unless `allowNonWorktree: true`.
 * Always snapshots a safety backup ref (`refs/agent-hub/checkpoints/pre-rewind/<ts>`) first,
 * restores the tree via `git read-tree --reset -u <tree>`, and removes post-checkpoint untracked files
 * while preserving `.git` and ignored files (e.g. `node_modules/`, `.env`).
 */
export async function rewindToCheckpoint(cwd, ref, { allowNonWorktree = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  if (!ctx.isWorktree && allowNonWorktree !== true) {
    throw statusError(
      403,
      'Rewinding files is restricted to isolated git worktrees (pass allowNonWorktree: true to override)',
    );
  }

  const cleanRef = validateGitRef(ref, 'ref');
  const [commitCheck, treeCheck] = await Promise.all([
    execGit(['rev-parse', '--verify', `${cleanRef}^{commit}`], ctx.root, { env }),
    execGit(['rev-parse', '--verify', `${cleanRef}^{tree}`], ctx.root, { env }),
  ]);
  if (!commitCheck.ok || !treeCheck.ok || !treeCheck.stdout.trim()) {
    throw statusError(404, `Checkpoint ref '${cleanRef}' not found`);
  }
  const targetOid = commitCheck.stdout.trim();
  const targetTree = treeCheck.stdout.trim();

  // 1. Always snapshot a safety backup before mutating the working tree
  const backup = await createCheckpoint(ctx.root, {
    channel: 'pre-rewind',
    runId: `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    label: `Pre-rewind backup before ${cleanRef}`,
    meta: { targetRef: cleanRef, targetOid },
    env,
  });

  // 2. Identify non-ignored untracked files currently in working tree and files in the target checkpoint tree
  const [untrackedBefore, lsTreeRes] = await Promise.all([
    listUntrackedFiles(ctx.root, '', env),
    execGit(['ls-tree', '-r', '--name-only', '-z', targetTree], ctx.root, { env }),
  ]);
  const targetFiles = new Set((lsTreeRes.ok && lsTreeRes.stdout ? lsTreeRes.stdout : '').split('\0').filter(Boolean));

  // 3. Remove non-ignored untracked files (those not in targetTree are post-checkpoint extras;
  // those in targetTree are removed so `git read-tree --reset -u` can recreate them cleanly without collision)
  const removedUntracked = [];
  for (const rel of untrackedBefore) {
    try {
      const safe = await resolveSafeRepoPath(ctx.root, rel);
      if (await pathExists(safe.abs)) {
        await fs.rm(safe.abs, { recursive: true, force: true });
        await pruneEmptyParents(safe.abs, ctx.root);
      }
      if (!targetFiles.has(rel)) {
        removedUntracked.push(rel);
      }
    } catch {
      /* never touch anything failing path safety check */
    }
  }

  // 4. Restore working tree and index to targetTree
  const readTree = await execGit(['read-tree', '--reset', '-u', targetTree], ctx.root, { env });
  if (!readTree.ok) {
    throw statusError(500, `Failed to restore checkpoint tree: ${(readTree.stderr || 'unknown error').trim()}`);
  }

  // 5. Re-align real index with HEAD without touching the restored working tree
  if (await hasHeadCommit(ctx.root, env)) {
    await execGit(['reset', '--mixed', '--quiet', 'HEAD'], ctx.root, { env });
  } else {
    await execGit(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '.'], ctx.root, { env });
  }

  return {
    ok: true,
    ref: cleanRef,
    oid: targetOid,
    tree: targetTree,
    backupRef: backup.ok ? backup.ref : '',
    removedUntracked,
  };
}
