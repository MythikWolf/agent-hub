import fs from 'node:fs';
import path from 'node:path';
import { evaluateAutoSafe } from './protected.mjs';

// No bearer, username, message field or saved queue object can recreate an assignment.
// Only the owner can arm a single scoped Codex credential on a single channel.
const targets = new Set(['claude', 'gemini']);
const sourceFile = /\.(?:md|txt|gd|gdshader|tscn|tres|js|mjs|ts|tsx|jsx|css|html|py|cpp|hpp|cs|rs|java|go|lua)$/i;
const sensitive = /(?:password|secret|token|credential|private[-_]?key|authinfo|keychain|keystore|vault|id_rsa|^agents\.md$|^claude\.md$|^gemini\.md$|^node_modules$|^vendor$|^hooks$|^__pycache__$)/i;
const nonlocal = /^(?:\\\\|\/\/|[a-z]+:\/\/)/i;

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function project(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || nonlocal.test(dir)) throw Error('Choose an absolute local project folder.');
  const root = fs.realpathSync.native(dir);
  if (nonlocal.test(root) || root === path.parse(root).root || !fs.statSync(root).isDirectory()) throw Error('Choose a project folder.');
  return root;
}

export function existingSource(root, rel, { missingLeaf = false } = {}) {
  if (typeof rel !== 'string' || rel.length > 400 || !sourceFile.test(rel) || path.isAbsolute(rel)) return null;
  const parts = rel.split(/[\\/]/);
  if (parts.some(segment => !segment || segment.startsWith('.') || /[:*?"<>|~\p{Cc}]|[. ]$/u.test(segment) ||
      sensitive.test(segment) || /^(?:aux|nul|prn|con|com\d|lpt\d)(?:\.|$)/i.test(segment))) return null;
  let file = root;
  try {
    for (const [i, segment] of parts.entries()) {
      const leaf = i === parts.length - 1;
      file = path.join(file, segment);
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info) return missingLeaf && leaf && inside(root, file) ? file : null;
      if (info.isSymbolicLink() || (leaf ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) return null;
    }
    return inside(root, file) && fs.realpathSync.native(file) === file ? file : null;
  } catch {
    // Disappearing or inaccessible files cannot receive a grant.
    return null;
  }
}

function validReplacement(pair) {
  return pair && typeof pair === 'object' && !Array.isArray(pair) &&
    Object.hasOwn(pair,'Target') && typeof pair.Target === 'string' && pair.Target.trim().length > 0 &&
    Object.hasOwn(pair,'Replacement') && typeof pair.Replacement === 'string' && pair.Replacement.trim().length > 0;
}

// Reject ambiguous requests rather than inferring permission from a summary.
function operation(worker, p) {
  const input = p.input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  let edit, fields, paths;
  if (worker === 'codex' && p.toolName === 'studio_read_file') {
    fields = ['file_path'];
    edit = false;
    paths = [input.file_path];
  } else if (worker === 'codex') {
    if (p.toolName !== 'file_change' || !p.codexUpdatePath || input.grantRoot !== '' ||
        !input.itemId || p.toolUseId !== input.itemId || !Array.isArray(input.paths) ||
        input.paths.length !== 1 || input.paths[0] !== p.codexUpdatePath) return null;
    fields = ['grantRoot', 'itemId', 'paths'];
    edit = true;
    paths = input.paths;
  } else if (worker === 'claude') {
    if (!['Read', 'Edit', 'Write'].includes(p.toolName)) return null;
    edit = p.toolName !== 'Read';
    fields = { Read: ['offset','limit','pages'], Edit: ['old_string','new_string','replace_all'], Write: ['content'] }[p.toolName];
    fields = ['file_path', ...fields];
    paths = [input.file_path];
    if (p.toolName === 'Write' && !input.content?.trim()) return null;
    if (p.toolName === 'Edit' && (!input.old_string || !input.new_string?.trim())) return null;
  } else if (worker === 'gemini') {
    // ACP normalizes deletes to file_change, and can offer only allow_always.
    if (!p.acpOnce || !['read','edit','write'].includes(p.acpKind)) return null;
    edit = p.acpKind !== 'read';
    if (edit && p.toolName !== 'file_change') return null;
    if (!edit && ['shell','file_change','AskUserQuestion','ExitPlanMode'].includes(p.toolName)) return null;
    if (input.paths !== undefined && !Array.isArray(input.paths)) return null;
    paths = [...(input.paths || []), ...p.acpLocations];
    // A Neon whole-file update is explicit about overwriting an existing
    // source. Require independent ACP location evidence and reject mixed formats.
    if (Object.hasOwn(input,'Content')) {
      if (!edit || input.Overwrite !== true || !Object.hasOwn(input,'Path') ||
          typeof input.Content !== 'string' || !input.Content.trim() || input.Content.includes('\0') ||
          !p.acpLocations.length) return null;
      fields = ['Path','paths','Content','Overwrite'];
      paths.push(input.Path);
    } else if (Object.hasOwn(input,'Path')) {
      // No nested paths or extra actions may inherit a replacement grant.
      fields = ['Path','paths'];
      paths.push(input.Path);
      if (edit) {
        if (p.acpKind !== 'edit') return null;
        if (Object.hasOwn(input,'Edits')) {
          if (!Array.isArray(input.Edits) || !input.Edits.length) return null;
          for (const pair of input.Edits) {
            if (!validReplacement(pair) || Object.keys(pair).length !== 2) return null;
          }
          fields.push('Edits');
        } else {
          if (!validReplacement(input)) return null;
          fields.push('Target','Replacement');
        }
      }
    } else {
      fields = ['file_path','path','paths','offset','limit','start_line','end_line'];
      if (edit) fields.push('content','old_string','new_string','replace_all');
      if (edit && !(input.content ?? input.new_string)?.trim()) return null;
      for (const key of ['file_path','path']) if (Object.hasOwn(input,key)) paths.push(input[key]);
    }
  } else return null;
  if (Object.keys(input).some(k => !fields.includes(k)) || !paths.length) return null;
  if (paths.some(v => typeof v !== 'string' || !v || nonlocal.test(v) || v.trim() !== v || /(^|[\\/])\.\.([\\/]|$)/.test(v))) return null;
  return { edit, paths };
}

// In a shared round even a manual approval must respect other cards' locks.
// This is a scope filter only. Approval still goes through the normal checks.
export function withinStudioScope(root, worker, request, files, writeFiles) {
  try {
    const op = operation(worker, request);
    if (!op) return false;
    const paths = new Set(op.paths.map(file => path.resolve(root, file)));
    if (paths.size !== 1) return false;
    const [file] = paths;
    const rel = path.relative(root, file).split(path.sep).join('/');
    return (op.edit ? writeFiles : files).includes(rel) &&
      existingSource(root, rel, { missingLeaf: op.edit }) === file;
  } catch { return false; }
}

// Shared by token-scoped delegation and owner-started Studio turns. Each caller
// revalidates its own lifetime and identity before checking a specific operation.
export function checkFileAccess(turn, worker, ctx, p, cwd, readOnlyDirs) {
  const op = operation(worker, p);
  if (!op || (op.edit && turn.mode !== 'edit')) return null;
  const paths = new Set(op.paths.map(v => path.resolve(cwd,v)));
  if (paths.size !== 1) return null;
  const [file] = paths;
  const root = turn.root;
  const rel = path.relative(root,file);
  if (!turn.approved.includes(file) || project(root) !== root || existingSource(root,rel) !== file) return null;
  if (ctx.resolvedWorktreeCwd && !inside(project(ctx.resolvedWorktreeCwd),file)) return null;
  for (const dir of readOnlyDirs) {
    const pinned = path.resolve(cwd,dir);
    if (inside(pinned,file) || (fs.existsSync(pinned) && inside(fs.realpathSync.native(pinned),file))) return null;
  }
  const result = evaluateAutoSafe(op.edit ? 'Edit' : 'Read', {file_path:file}, {allowedRoots:[root],readOnlyDirs,cwd});
  if (!result.allow) return null;
  return { action: op.edit ? 'edit' : 'read', file: rel };
}

export class Delegation {
  #grant = null;
  #pending = new WeakMap();
  #turns = new WeakMap();
  constructor(db, excluded = []) {
    this.db = db;
    this.excluded = excluded.map(dir => fs.realpathSync.native(dir));
  }

  #active(id) {
    return this.db.listParticipantTokens({agent_id:'codex'}).some(t => t.id === id && t.agent_id === 'codex' && t.active);
  }

  configure({ tokenId, channel, root, mode, hours }) {
    if (!Number.isSafeInteger(tokenId) || !this.#active(tokenId)) throw Error('Select an active scoped Codex token.');
    if (typeof channel !== 'string' || !channel || !this.db.getChannel(channel) || this.db.getChannel(channel).archived) throw Error('Select an active channel.');
    if (!['read','edit'].includes(mode) || ![1,4,8].includes(hours)) throw Error('Select access and duration.');
    const folder = project(root);
    if (this.excluded.some(dir => inside(dir, folder) || inside(folder, dir))) throw Error('Keep the Hub application and room data outside the project.');
    this.#grant = Object.freeze({ tokenId, channel, root: folder, mode, expires: Date.now()+hours*3600000 });
    return this.#grant;
  }

  revoke() { this.#grant = null; }
  current() {
    const grant = this.#grant;
    if (grant && (grant.expires <= Date.now() || !this.#active(grant.tokenId))) this.revoke();
    return this.#grant;
  }

  authorize(auth, args) {
    const grant = this.current();
    if (!grant || auth.actor !== 'api' || auth.boundAgent !== 'codex' || auth.tokenId !== grant.tokenId)
      throw Error('Trusted delegation needs the scoped Codex token selected by the local owner.');
    const { to, files, delegate: mode } = args;
    if (args.channel !== grant.channel || !Array.isArray(to) || to.length !== 1 || !targets.has(to[0]))
      throw Error('Choose the authorized channel and exactly one target, claude or gemini.');
    if (mode !== 'read' && !(mode === 'edit' && grant.mode === 'edit')) throw Error('Access exceeds owner grant.');
    if (!Array.isArray(files) || files.length < 1 || files.length > 12) throw Error('Name 1 to 12 existing source files.');
    let approved;
    try { approved = files.map(f => existingSource(grant.root,f)); } catch { /* reject below */ }
    if (!approved || approved.includes(null)) throw Error('Only existing, non-sensitive, project-relative source files qualify.');
    return { grant, worker: to[0], mode, approved };
  }

  bind(message, permit) {
    if (permit && message.sender === 'codex' && message.channel === permit.grant.channel && message.meta?.scoped_token)
      this.#pending.set(message, permit);
  }

  start(ctx, c, queued, overrides) {
    const permit = this.#pending.get(ctx.msg);
    if (!permit || permit.worker !== c.id) return;
    this.#pending.delete(ctx.msg);
    if (queued.overrideText != null || ctx.hop || ctx.planMode || overrides?.approvalMode || ctx.effectiveMode !== 'ask') return;
    if (!['ask','auto_safe'].includes(c.approvalMode)) return;
    if (c.id === 'claude' ? c.provider !== 'claude' : c.provider !== 'acp') return;
    this.#turns.set(ctx, {...permit, remaining: 24, seq: ctx.msg.seq, body: ctx.msg.body});
  }

  check(ctx, c, p, cwd, readOnlyDirs) {
    const turn = this.#turns.get(ctx);
    if (!turn || c.id !== turn.worker || !turn.remaining || ctx.interrupted || ctx.planMode || ctx.effectiveMode !== 'ask') return null;
    if (!['ask','auto_safe'].includes(c.approvalMode) || ctx.msg.seq !== turn.seq) return null;
    try {
      if (turn.grant !== this.current() || ctx.channel !== turn.grant.channel) return null;
      const channel = this.db.getChannel(ctx.channel);
      if (!channel || channel.archived) return null;
      const message = this.db.getMessage(turn.seq);
      if (!message || message.deleted_at || message.body !== turn.body || message.sender !== 'codex' || message.channel !== ctx.channel) return null;
      const op = checkFileAccess({ ...turn, root: turn.grant.root }, c.id, ctx, p, cwd, readOnlyDirs);
      if (!op) return null;
      turn.remaining--;
      return { ...op, seq: turn.seq, tokenId: turn.grant.tokenId };
    } catch { return null; }
  }
}
