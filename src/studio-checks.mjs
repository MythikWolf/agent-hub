import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createCheckpoint, execGit, resolveGitRoot } from './git.mjs';
import { redactSecrets } from './runners/schema.mjs';

// A local owner chooses one of these commands when starting a session. Messages,
// project configuration, reviewers and model replies cannot supply command lines.
export const checkLabels = {
  git: 'Git whitespace check only',
  node: 'node --test',
  npm: 'npm test',
  python: 'python -m unittest discover',
  game: 'python tests/run_checks.py',
  cargo: 'cargo test --locked',
};

function commandFor(profile) {
  const python = process.platform === 'win32' ? 'python.exe' : 'python3';
  switch (profile) {
    case 'node': return [process.execPath, '--test'];
    case 'npm': {
      if (process.platform !== 'win32') return ['npm', 'test'];
      const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (!fs.existsSync(cli)) throw new Error('The Node installation has no npm CLI.');
      return [process.execPath, cli, 'test'];
    }
    case 'python': return [python, '-m', 'unittest', 'discover'];
    case 'game': return [python, 'tests/run_checks.py'];
    case 'cargo': return ['cargo', 'test', '--locked'];
    default: throw new Error('Unknown check profile.');
  }
}

function testEnvironment() {
  const env = { CI: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' };
  // Do not hand the child the Hub token, provider keys or agent configuration.
  const allowed = new Set(['path', 'home', 'userprofile', 'systemroot', 'windir', 'appdata', 'localappdata',
    'programfiles', 'programfiles(x86)', 'temp', 'tmp', 'tmpdir', 'pathext', 'lang', 'lc_all', 'comspec',
    'homedrive', 'homepath', 'username', 'user', 'number_of_processors', 'processor_architecture']);
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.has(key.toLowerCase())) env[key] = value;
  }
  return env;
}

function stopTests(child) {
  if (!child.pid || child.exitCode != null || child.signalCode != null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
    const kill = spawn(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    kill.on('error', () => child.kill());
    kill.on('exit', code => { if (code) child.kill(); });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

export async function runProjectCheck(root, profile, signal, timeout = 15 * 60_000) {
  signal.throwIfAborted();
  const [executable, ...args] = commandFor(profile);
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(executable, args, {
      cwd: root, env: testEnvironment(), shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tail = '';
    let error = '';
    function append(chunk) { tail = (tail + chunk).slice(-8192); }
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);
    const stop = () => {
      error = signal.aborted ? 'Session stopped.' : 'Test time limit reached.';
      stopTests(child);
    };
    const timer = setTimeout(stop, timeout);
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', err => { error = err.message; });
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve({
        ok: code === 0 && !error, code, command: checkLabels[profile], elapsed: Date.now() - started,
        output: redactSecrets((error + '\n' + tail).trim()).slice(-4000),
      });
    });
  });
}

export async function verifyRepository(root) {
  const result = await resolveGitRoot(root);
  if (!result.isGit || fs.realpathSync.native(result.root) !== root) {
    throw new Error('Choose the top folder of a local Git repository so Studio can save checkpoints.');
  }
}

export async function verifySources(root, files) {
  const ignored = await execGit(['check-ignore', '--', ...files], root);
  if (ignored.ok) throw new Error('A named file is ignored by Git. Choose files that can be checkpointed.');
  if (ignored.code !== 1) throw new Error('Could not verify the named files with Git.');
}

export function verifyIndex(before, after) {
  if (before.head !== after.head || before.branch !== after.branch || before.index !== after.index) {
    throw new Error('The branch, commit or staged files changed during the session. Inspect Git before continuing.');
  }
}

export async function snapshot(board, run, card, phase) {
  await verifyRepository(board.root);
  const point = await createCheckpoint(board.root, {
    channel: board.channel,
    runId: 'studio-' + run.id + '-' + card.id + '-' + phase,
    label: 'Studio ' + card.id + ' · ' + phase + ' · ' + card.title,
    meta: { studio: run.id, card: card.id, phase },
  });
  if (!point.ok) throw new Error('Git could not save a checkpoint.');
  const [staged, branch] = await Promise.all([
    execGit(['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', '--raw', '--no-abbrev', '-z', '--'], board.root),
    execGit(['symbolic-ref', '--quiet', 'HEAD'], board.root),
  ]);
  if (!staged.ok || (!branch.ok && branch.code !== 1)) throw new Error('Could not verify the Git branch and staged files.');
  return {
    ref: point.ref, oid: point.oid, tree: point.tree, head: point.head, branch: branch.stdout.trim(),
    index: createHash('sha256').update(staged.stdout).digest('hex'),
  };
}

// Diff the two hidden refs by immutable object ID, including untracked work.
// The owner's pre-existing changes are in the first snapshot, outside this diff.
export async function checkScope(root, entry, files) {
  verifyIndex(entry.before, entry.after);
  const range = [entry.before.oid, entry.after.oid, '--'];
  const base = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const names = await execGit([...base, '--name-only', '-z', ...range], root);
  if (!names.ok) throw new Error('Could not inspect checkpoint files.');
  const changed = names.stdout.split('\0').filter(Boolean);

  const unexpected = changed.filter(name => !files.includes(name));
  if (unexpected.length) throw new Error('Changes outside the card require owner review: ' + unexpected.slice(0, 8).join(', '));
  return changed;
}

// Validate the whole round before extracting a single worker's cumulative patch.
// Literal pathspecs prevent brackets in source names from widening the diff.
export async function inspectChanges(root, entry, files, roundFiles = files) {
  const changed = (await checkScope(root, entry, roundFiles)).filter(file => files.includes(file));
  if (!changed.length) return { changed, issue: 'No file changes since the starting checkpoint.' };
  const range = [entry.before.oid, entry.after.oid, '--', ...changed.map(name => ':(literal)' + name)];
  const base = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const whitespace = await execGit([...base, '--check', ...range], root);
  if (!whitespace.ok) {
    return { changed, issue: redactSecrets(whitespace.stdout || whitespace.stderr || 'Git whitespace check failed.').slice(0, 2000) };
  }
  const diff = await execGit([...base, '--unified=3', ...range], root, { maxBuffer: 256 * 1024 });
  if (!diff.ok || diff.stdout.length > 48000 || /^(?:Binary files |GIT binary patch|(?:old|new|deleted file|new file) mode (?:120000|160000))/m.test(diff.stdout)) {
    throw new Error('This patch needs manual review because it is large, binary or contains links.');
  }
  return { changed, patch: redactSecrets(diff.stdout) };
}
