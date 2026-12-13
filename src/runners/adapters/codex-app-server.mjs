// Codex app-server adapter: one long-lived `codex app-server --stdio` process per managed agent.
// Speaks Codex app-server JSON-RPC v2 (verified against codex-cli 0.172.0 generated JSON schema):
//   client -> initialize { clientInfo, capabilities }
//   client -> initialized (notification)
//   client -> thread/start | thread/resume { cwd, model, approvalPolicy, sandbox, developerInstructions }
//   client -> turn/start { threadId, input: [{ type: 'text', text }], cwd, model, effort, approvalPolicy, sandboxPolicy }
//   client -> turn/interrupt { threadId, turnId }
//   server -> item/agentMessage/delta, item/started, item/completed, turn/diff/updated,
//             thread/tokenUsage/updated, turn/completed
//   server -> item/commandExecution/requestApproval, item/fileChange/requestApproval,
//             item/permissions/requestApproval, item/tool/requestUserInput (reverse requests)
//
// Protected actions (git push, cast send, npm publish, ...) still go through RunnerManager's
// protectedReason() check on 'exec_command' and are never auto-approved or always-allowed.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { isInsideDir } from '../workspace.mjs';
import { summarizeToolInput } from './summaries.mjs';

function tomlString(s) {
  const str = String(s);
  return str.includes("'") || /[\r\n]/.test(str) ? JSON.stringify(str) : `'${str}'`;
}

// Only a current, unambiguous update can receive a one-shot Studio edit.
// Derive this from the CLI event itself. A request summary or grantRoot alone
// cannot distinguish an update from a delete, rename or wider permission.
export function codexUpdatePath(params, changes, threadId, turnId) {
  if (!threadId || !turnId || params.threadId !== threadId || params.turnId !== turnId ||
      !params.itemId || params.grantRoot != null || params.fileChanges != null ||
      !Array.isArray(changes) || changes.length !== 1) return '';
  const change = changes[0];
  if (!change || typeof change.path !== 'string' || !change.path || change.kind?.type !== 'update' ||
      Object.keys(change).some(k => !['path', 'kind', 'diff'].includes(k)) ||
      Object.keys(change.kind).some(k => k !== 'type' && !['movePath', 'move_path'].includes(k)) ||
      change.kind.move_path != null || change.kind.movePath != null ||
      typeof change.diff !== 'string' || change.diff.length > 48000 || !change.diff.startsWith('@@ ') ||
      !/^\+[ \t]*[^\s+]/m.test(change.diff) || /^(?:diff --git |--- |\+\+\+ )/m.test(change.diff)) return '';
  return change.path;
}

export function codexApprovalPolicy(approvalMode) {
  if (approvalMode === 'read-only') return 'never';
  if (approvalMode === 'auto-edits') return 'on-request';
  return 'untrusted'; // 'ask', 'auto_safe', 'plan', 'yolo': prompt so Agent Hub enforces policy
}

export function codexSandboxMode(approvalMode) {
  return approvalMode === 'read-only' || approvalMode === 'plan' ? 'read-only' : 'workspace-write';
}

export function codexSandboxPolicy(approvalMode, cwd, addDirs = [], readOnlyDirs = []) {
  if (approvalMode === 'read-only' || approvalMode === 'plan') {
    return { type: 'readOnly', networkAccess: false };
  }
  const ro = (readOnlyDirs || []).filter(Boolean);
  const writableRoots = [...new Set([cwd, ...(addDirs || [])].filter(Boolean))].filter(
    (root) => !ro.some((d) => isInsideDir(root, d)),
  );
  if (!writableRoots.length) {
    return { type: 'readOnly', networkAccess: false };
  }
  return {
    type: 'workspaceWrite',
    writableRoots,
    networkAccess: false,
  };
}

export function buildCodexAppServerArgs(config, { disableMcp = [], hubMcp = null } = {}) {
  const args = ['app-server', '--stdio'];
  if (config.effort) args.push('-c', `model_reasoning_effort="${config.effort}"`);
  for (const name of disableMcp) {
    if (/^[A-Za-z0-9_-]+$/.test(name)) args.push('-c', `mcp_servers.${name}.enabled=false`);
  }
  if (hubMcp) {
    args.push('-c', `mcp_servers.agent_hub_runner.command=${tomlString(hubMcp.command)}`);
    args.push('-c', `mcp_servers.agent_hub_runner.args=[${hubMcp.args.map(tomlString).join(', ')}]`);
  }
  args.push('-c', `sandbox_mode="${codexSandboxMode(config.approvalMode)}"`);
  // Network stays off inside workspace-write sandbox so pushes/publishes/txs cannot leave the machine.
  args.push('-c', 'sandbox_workspace_write.network_access=false');
  return args;
}

const studioReader = {
  type: 'function', name: 'studio_read_file',
  description: 'Read one existing text source assigned to this Studio card, using the exact project-relative path.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
};

export class CodexAppServerSession extends EventEmitter {
  constructor({ config, command, cwd, env, resumeSessionId = null, codexMcp = {}, systemPrompt = '', readOnlyDirs = [], readSource }) {
    super();
    this.persistent = true;
    this.config = config;
    this.command = command;
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId || null;
    this.codexMcp = codexMcp;
    this.systemPrompt = systemPrompt || '';
    this.readOnlyDirs = readOnlyDirs || [];
    this.readSource = readSource;
    this.child = null;
    this.exited = false;
    this.busy = false;
    this.initialized = false;
    this.threadReady = false;
    this.nextId = 1;
    this.pendingRpc = new Map(); // id -> { resolve, reject, timer }
    this.pendingPermissions = new Map(); // requestKey -> { id, kind, params }
    this.activeTurnId = null;
    this.streamedItems = new Set();
    this.streamedOutputItems = new Set();
    this.itemFiles = new Map(); // itemId -> changes[]
    this.itemStartedAt = new Map(); // itemId -> ms timestamp
    this.lastTurnDiff = '';
    this.lastUsage = null;
    this.modelContextWindow = 0;
    this.activeModel = config.model || '';
    this.turnThinking = '';
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.lastTextItemId = null;
    this.turnText = '';
    this.initInfo = null;
    this.startPromise = null;
    this.stderrTail = '';
    this.lastError = '';
    this.exitFallbackTimer = null;
  }

  get alive() {
    return Boolean(this.child) && !this.exited;
  }

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode', 'cwd', 'worktreeCwd'].includes(k));
  }

  start() {
    if (this.alive) return;
    const args = [
      ...this.command.prefixArgs,
      ...buildCodexAppServerArgs(this.config, this.codexMcp),
    ];
    this.exited = false;
    this.initialized = false;
    this.threadReady = false;
    this.stderrTail = '';
    if (this.exitFallbackTimer) {
      clearTimeout(this.exitFallbackTimer);
      this.exitFallbackTimer = null;
    }
    const child = spawn(this.command.file, args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    this.child = child;
    child.stdin.on('error', () => {});
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => this.#onLine(line));
    child.stderr.on('data', (d) => {
      const chunk = String(d);
      this.stderrTail = (this.stderrTail + chunk).slice(-2048);
      this.emit('log', { stream: 'stderr', text: chunk.slice(0, 4000) });
    });
    child.on('error', (err) => {
      this.emit('log', { stream: 'spawn', text: err.message });
      this.#onExit(null, null, err.message);
    });
    child.on('close', (code, signal) => this.#onExit(code, signal));
    child.on('exit', (code, signal) => {
      this.exitFallbackTimer = setTimeout(() => this.#onExit(code, signal), 2000);
      this.exitFallbackTimer.unref?.();
    });
  }

  async sendTurn(text, turnOpts = {}) {
    if (!this.alive) this.start();
    this.busy = true;
    this.activeTurnId = null;
    this.streamedItems.clear();
    this.streamedOutputItems.clear();
    this.itemFiles.clear();
    this.itemStartedAt.clear();
    this.lastTurnDiff = '';
    this.lastUsage = null;
    this.turnThinking = '';
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.lastTextItemId = null;
    this.turnText = '';
    this.lastError = '';

    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const effectiveMode = overrides.planMode === true ? 'plan' : overrides.approvalMode || this.config.approvalMode;
    const effectiveModel = overrides.model !== undefined ? overrides.model : this.config.model;
    const effectiveEffort = overrides.effort !== undefined ? overrides.effort : this.config.effort;
    const effectiveCwd = overrides.worktreeCwd || overrides.cwd || this.cwd;
    if (effectiveModel) this.activeModel = effectiveModel;

    try {
      await this.#ensureThread();
      const approvalPolicy = codexApprovalPolicy(effectiveMode);
      const sandboxPolicy = codexSandboxPolicy(effectiveMode, effectiveCwd, this.config.addDirs, this.readOnlyDirs);
      const serviceTier =
        this.config.speed === 'fast'
          ? 'priority'
          : this.config.speed === 'ultrafast'
            ? 'ultrafast'
            : null;
      const input = [{ type: 'text', text }];
      for (const img of Array.isArray(turnOpts?.images) ? turnOpts.images : []) {
        if (img?.path) {
          input.push({ type: 'localImage', path: img.path });
        } else if (img?.base64 && img?.mime) {
          input.push({ type: 'image', url: `data:${img.mime};base64,${img.base64}` });
        }
      }
      const turnRes = await this.#request('turn/start', {
        threadId: this.sessionId,
        input,
        cwd: effectiveCwd,
        model: effectiveModel || null,
        effort: effectiveEffort || null,
        ...(serviceTier ? { serviceTier } : {}),
        approvalPolicy,
        sandboxPolicy,
      });
      if (turnRes?.turn?.id) this.activeTurnId = turnRes.turn.id;
      const turnResModel = turnRes?.turn?.model || turnRes?.model || turnRes?.thread?.model || '';
      if (turnResModel) this.activeModel = turnResModel;
      // Some fast responses finish inline on turn/start; normally turn/completed notification ends the turn.
      if (turnRes?.turn?.status && turnRes.turn.status !== 'inProgress') {
        this.#finishTurn(turnRes.turn);
      }
    } catch (err) {
      if (this.busy) {
        this.busy = false;
        const model = this.activeModel || this.config.model || '';
        const costUsd = estimateTurnCost(model, this.lastUsage, { provider: 'codex' });
        this.emit('turn_end', {
          ok: false,
          resultText: this.turnText,
          costUsd,
          usage: this.lastUsage,
          lastStepUsage: this.lastUsage,
          contextWindow: this.modelContextWindow || getContextWindow(model, { provider: 'codex' }),
          model,
          sessionId: this.sessionId,
          diff: this.lastTurnDiff,
          error: err.message || 'codex app-server turn failed',
          denials: [],
        });
      }
    }
  }

  async #ensureThread() {
    if (this.initialized && this.threadReady && this.sessionId) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      if (!this.initialized) {
        this.initInfo = await this.#request('initialize', {
          clientInfo: { name: 'agent-hub', title: 'Agent Hub', version: '1.0.0' },
          capabilities: { experimentalApi: Boolean(this.readSource) },
        });
        this.#notify('initialized');
        this.initialized = true;
      }
      if (!this.threadReady) {
        const approvalPolicy = codexApprovalPolicy(this.config.approvalMode);
        const sandbox = codexSandboxMode(this.config.approvalMode);
        let res = null;
        if (this.sessionId) {
          try {
            res = await this.#request('thread/resume', {
              threadId: this.sessionId,
              cwd: this.cwd,
              model: this.config.model || null,
              approvalPolicy,
              sandbox,
            });
          } catch {
            // Stale or unknown thread id: fall back to a fresh thread cleanly.
            this.sessionId = null;
          }
        }
        if (!res) {
          res = await this.#request('thread/start', {
            cwd: this.cwd,
            model: this.config.model || null,
            approvalPolicy,
            sandbox,
            developerInstructions: this.systemPrompt || null,
            ...(this.readSource ? {dynamicTools: [studioReader]} : {}),
          });
        }
        this.sessionId = res?.thread?.id || this.sessionId;
        const discoveredModel = res?.model || res?.thread?.model || '';
        if (discoveredModel) this.activeModel = discoveredModel;
        const sessionModel = this.activeModel || this.config.model || '';
        this.threadReady = true;
        this.emit('session', {
          sessionId: this.sessionId,
          model: sessionModel,
          inventory: {
            version: this.initInfo?.userAgent || res?.thread?.cliVersion || '',
            model: sessionModel,
            cwd: res?.cwd || this.cwd,
            permissionMode: typeof res?.approvalPolicy === 'string' ? res.approvalPolicy : approvalPolicy,
            transport: 'codex-app-server',
            at: new Date().toISOString(),
          },
        });
      }
    })();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  respondPermission(requestId, decision) {
    const key = String(requestId);
    const rec = this.pendingPermissions.get(key);
    if (!rec) return false;
    this.pendingPermissions.delete(key);
    let result;
    if (rec.kind === 'command' || rec.kind === 'file_change') {
      const dec =
        decision.behavior === 'allow'
          ? decision.always
            ? 'acceptForSession'
            : 'accept'
          : decision.interrupt
            ? 'cancel'
            : 'decline';
      result = { decision: dec };
    } else if (rec.kind === 'permissions') {
      result = {
        permissions: decision.behavior === 'allow' ? rec.params?.permissions || {} : {},
        scope: decision.always ? 'session' : 'turn',
      };
    } else if (rec.kind === 'user_input') {
      const rawAnswers =
        decision.updatedInput?.answers ??
        (decision.updatedInput && typeof decision.updatedInput === 'object' ? decision.updatedInput : {});
      result = { answers: rawAnswers };
    } else {
      result = { decision: decision.behavior === 'allow' ? 'accept' : 'decline' };
    }
    this.#write({ id: rec.id, result });
    return true;
  }

  interrupt() {
    if (!this.alive) return false;
    for (const key of [...this.pendingPermissions.keys()]) {
      this.respondPermission(key, { behavior: 'deny', message: 'Interrupted by the human.', interrupt: true });
    }
    if (this.sessionId && this.activeTurnId) {
      this.#request('turn/interrupt', { threadId: this.sessionId, turnId: this.activeTurnId }, 5000).catch(() => {});
    }
    return true;
  }

  stop() {
    if (!this.child || this.exited) return Promise.resolve();
    const c = this.child;
    const exited = new Promise((resolve) => c.once('close', resolve));
    try {
      c.stdin.end();
    } catch {
      /* ignore */
    }
    const t = setTimeout(() => {
      if (!this.exited) killTree(c);
    }, 1500);
    t.unref?.();
    return Promise.race([exited, new Promise((r) => setTimeout(r, 4000).unref?.())]).finally(() => clearTimeout(t));
  }

  #write(obj) {
    if (!this.child || this.exited) return;
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
    } catch (err) {
      this.emit('log', { stream: 'stdin', text: err.message });
    }
  }

  #notify(method, params) {
    const msg = params === undefined ? { method } : { method, params };
    this.#write(msg);
  }

  #request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new Error('codex app-server is not running'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (!this.pendingRpc.has(id)) return;
        this.pendingRpc.delete(id);
        reject(new Error(`codex app-server '${method}' timed out`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingRpc.set(id, { resolve, reject, timer });
      this.#write(params === undefined ? { id, method } : { id, method, params });
    });
  }

  #emitText(delta, itemId = null) {
    if (!delta) return;
    const sameItem = Boolean(itemId && this.lastTextItemId && itemId === this.lastTextItemId);
    const newItem = Boolean(itemId && this.lastTextItemId && itemId !== this.lastTextItemId);
    const safeNoIdBoundary =
      (!itemId || !this.lastTextItemId) && (!this.turnText || /[\s.!?:)\]"']$/.test(this.turnText));
    if (this.lastEmittedTool && this.emittedText && !this.turnText.endsWith('\n\n') && (newItem || safeNoIdBoundary)) {
      this.turnText += '\n\n';
      this.emit('text', { delta: '\n\n' });
      this.lastEmittedTool = false;
    } else if (!sameItem) {
      this.lastEmittedTool = false;
    }
    if (itemId) this.lastTextItemId = itemId;
    this.emittedText = true;
    this.turnText += delta;
    this.emit('text', { delta });
  }

  #onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      this.emit('log', { stream: 'stdout', text: trimmed.slice(0, 2000) });
      return;
    }

    // Response to one of our outgoing JSON-RPC requests
    if (msg.id !== undefined && !msg.method) {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpc.delete(msg.id);
      if (msg.error) {
        const base = msg.error.message || JSON.stringify(msg.error);
        const data = msg.error.data;
        const extra =
          data === undefined || data === null
            ? ''
            : typeof data === 'string'
              ? data
              : data?.message || data?.detail || JSON.stringify(data);
        const errText = extra && !base.includes(extra) ? `${base}: ${String(extra).slice(0, 400)}` : base;
        pending.reject(new Error(errText));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Reverse request from app-server (interactive approvals, user input, etc.)
    if (msg.id !== undefined && msg.method) {
      this.#onServerRequest(msg);
      return;
    }

    // Notification from app-server
    if (msg.method) {
      this.#onNotification(msg.method, msg.params || {});
    }
  }

  #onServerRequest(msg) {
    const params = msg.params || {};
    const key = String(msg.id);
    switch (msg.method) {
      case 'item/tool/call': {
        const args = params.arguments;
        let text = null;
        if (this.readSource && this.busy && this.sessionId && this.activeTurnId &&
            params.threadId === this.sessionId && params.turnId === this.activeTurnId &&
            params.tool === studioReader.name && !params.namespace && args && typeof args.path === 'string' &&
            Object.keys(args).length === 1) {
          try { text = this.readSource(args.path); } catch { /* Return no file or host details on errors. */ }
        }
        const success = typeof text === 'string';
        this.#write({ id: msg.id, result: {
          success, contentItems: [{ type: 'inputText', text: success ? text : 'File unavailable for this Studio turn.' }],
        } });
        return;
      }
      case 'item/commandExecution/requestApproval':
      case 'execCommandApproval': {
        const command = Array.isArray(params.command) ? params.command.join(' ') : String(params.command || '');
        const input = {
          command,
          cwd: params.cwd || this.cwd,
          ...(params.commandActions ? { commandActions: params.commandActions } : {}),
        };
        this.pendingPermissions.set(key, { id: msg.id, kind: 'command', params });
        this.emit('permission', {
          requestId: key,
          toolName: 'exec_command',
          input,
          summary: summarizeToolInput('exec_command', input),
          reason: params.reason || '',
          suggestions: [{ type: 'acceptForSession' }],
          toolUseId: params.itemId || params.callId || null,
        });
        return;
      }
      case 'item/fileChange/requestApproval':
      case 'applyPatchApproval': {
        const changes = this.itemFiles.get(params.itemId) || params.fileChanges || [];
        const paths = Array.isArray(changes) ? changes.map((c) => c.path).filter(Boolean) : Object.keys(changes || {});
        const input = { grantRoot: params.grantRoot || '', itemId: params.itemId || '', paths };
        this.pendingPermissions.set(key, { id: msg.id, kind: 'file_change', params });
        this.emit('permission', {
          requestId: key,
          toolName: 'file_change',
          codexUpdatePath: msg.method === 'item/fileChange/requestApproval' && this.busy
            ? codexUpdatePath(params, this.itemFiles.get(params.itemId), this.sessionId, this.activeTurnId)
            : '',
          input,
          summary: summarizeToolInput('file_change', input),
          reason: params.reason || '',
          suggestions: [{ type: 'acceptForSession' }],
          toolUseId: params.itemId || null,
        });
        return;
      }
      case 'item/permissions/requestApproval': {
        const input = params.permissions || {};
        this.pendingPermissions.set(key, { id: msg.id, kind: 'permissions', params });
        this.emit('permission', {
          requestId: key,
          toolName: 'permissions',
          input,
          summary: params.reason || 'Additional sandbox permissions',
          reason: params.reason || '',
          suggestions: [{ type: 'session' }],
          toolUseId: params.itemId || null,
        });
        return;
      }
      case 'item/tool/requestUserInput': {
        const questions = Array.isArray(params.questions) ? params.questions : [];
        const input = { questions };
        this.pendingPermissions.set(key, { id: msg.id, kind: 'user_input', params });
        this.emit('permission', {
          requestId: key,
          toolName: 'AskUserQuestion',
          input,
          summary: summarizeToolInput('AskUserQuestion', input),
          reason: '',
          suggestions: [],
          toolUseId: params.itemId || null,
        });
        return;
      }
      default:
        // Answer unknown host callbacks with MethodNotFound so the CLI never hangs.
        this.#write({
          id: msg.id,
          error: { code: -32601, message: `Agent Hub does not handle '${msg.method}'` },
        });
    }
  }

  #onNotification(method, params) {
    switch (method) {
      case 'thread/started': {
        if (params.thread?.id) this.sessionId = params.thread.id;
        const model = params.model || params.thread?.model || '';
        if (model) this.activeModel = model;
        return;
      }
      case 'turn/started': {
        if (params.turn?.id) this.activeTurnId = params.turn.id;
        const model = params.turn?.model || params.model || params.thread?.model || '';
        if (model) this.activeModel = model;
        return;
      }
      case 'item/agentMessage/delta':
        if (params.itemId) this.streamedItems.add(params.itemId);
        if (params.delta) this.#emitText(params.delta, params.itemId || null);
        return;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
      case 'item/reasoning/delta': {
        const delta = String(params.delta ?? params.text ?? '');
        if (delta) {
          this.turnThinking += delta;
          this.emit('thinking_delta', { delta });
        }
        return;
      }
      case 'turn/plan/updated':
      case 'item/plan/updated': {
        const raw = Array.isArray(params.plan) ? params.plan : Array.isArray(params.steps) ? params.steps : Array.isArray(params.items) ? params.items : [];
        if (raw.length) {
          this.emit('plan', {
            items: raw.map((it) => ({
              content: String(it?.step || it?.content || it?.title || it || ''),
              status: String(it?.status || 'pending'),
              priority: String(it?.priority || ''),
            })),
          });
        }
        return;
      }
      case 'item/commandExecution/outputDelta': {
        const text = String(params.delta || '');
        if (text) {
          if (params.itemId) this.streamedOutputItems.add(params.itemId);
          this.emit('output', {
            id: params.itemId || '',
            tool: 'exec_command',
            stream: 'stdout',
            text,
          });
        }
        return;
      }
      case 'item/started': {
        const item = params.item || {};
        if (item.id) this.itemStartedAt.set(item.id, Date.now());
        if (item.type === 'commandExecution') {
          this.lastEmittedTool = true;
          this.emit('tool', {
            id: item.id,
            name: 'exec_command',
            input: { command: item.command, cwd: item.cwd },
            summary: summarizeToolInput('exec_command', { command: item.command }),
          });
        } else if (item.type === 'fileChange') {
          this.lastEmittedTool = true;
          if (Array.isArray(item.changes)) this.itemFiles.set(item.id, item.changes);
          const paths = (item.changes || []).map((c) => c.path).filter(Boolean);
          this.emit('tool', {
            id: item.id,
            name: 'file_change',
            input: { paths },
            summary: summarizeToolInput('file_change', { paths }),
          });
        } else if (item.type === 'mcpToolCall') {
          this.lastEmittedTool = true;
          const name = item.server ? `mcp__${item.server}__${item.tool}` : String(item.tool || 'mcp');
          this.emit('tool', {
            id: item.id,
            name,
            input: item.arguments || {},
            summary: summarizeToolInput(name, item.arguments || {}),
          });
        } else if (item.type === 'webSearch') {
          this.lastEmittedTool = true;
          this.emit('tool', {
            id: item.id,
            name: 'WebSearch',
            input: { query: item.query || '' },
            summary: summarizeToolInput('WebSearch', { query: item.query || '' }),
          });
        }
        return;
      }
      case 'item/completed': {
        const item = params.item || {};
        const startedAt = item.id ? this.itemStartedAt.get(item.id) : null;
        const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
        if (item.type === 'agentMessage') {
          if (!this.streamedItems.has(item.id) && item.text) this.#emitText(item.text, item.id || null);
        } else if (item.type === 'reasoning') {
          const text = Array.isArray(item.summary)
            ? item.summary.map((s) => (typeof s === 'string' ? s : s?.text || '')).join('\n')
            : String(item.summary || item.text || this.turnThinking || '');
          if (text.trim()) {
            this.emit('thinking', { text: text.trim() });
          }
        } else if (item.type === 'commandExecution') {
          // Strict exit-code check: Codex sets status='completed' even on non-zero exit codes.
          const hasExitCode = typeof item.exitCode === 'number' && Number.isFinite(item.exitCode);
          const ok = hasExitCode ? item.exitCode === 0 : item.status === 'completed';
          const outText = String(item.aggregatedOutput || '');
          if (outText && !this.streamedOutputItems.has(item.id)) {
            this.emit('output', {
              id: item.id || '',
              tool: 'exec_command',
              stream: ok ? 'stdout' : 'stderr',
              text: outText,
            });
          }
          this.emit('tool_result', {
            id: item.id,
            ok,
            exitCode: hasExitCode ? item.exitCode : null,
            summary: outText.slice(0, 300),
            output: outText.slice(0, 2000),
            durationMs,
          });
        } else if (item.type === 'fileChange') {
          if (Array.isArray(item.changes)) this.itemFiles.set(item.id, item.changes);
          const paths = (item.changes || []).map((c) => c.path).filter(Boolean);
          this.emit('tool_result', {
            id: item.id,
            ok: item.status === 'completed',
            summary: paths.join(', ').slice(0, 300),
            output: paths.join('\n').slice(0, 2000),
            durationMs,
            ...(paths.length ? { fileEdit: { path: paths[0], paths } } : {}),
          });
        } else if (item.type === 'mcpToolCall') {
          const errMsg = String(item.error?.message || '');
          const resText = errMsg || (typeof item.result === 'string' ? item.result : item.result ? JSON.stringify(item.result) : '');
          this.emit('tool_result', {
            id: item.id,
            ok: !item.error && item.status === 'completed',
            summary: resText.slice(0, 300),
            output: resText.slice(0, 2000),
            durationMs,
          });
        } else if (item.type === 'webSearch') {
          this.emit('tool_result', {
            id: item.id,
            ok: item.status === 'completed',
            summary: String(item.query || '').slice(0, 300),
            durationMs,
          });
        }
        return;
      }
      case 'turn/diff/updated':
        this.lastTurnDiff = String(params.diff || '');
        if (this.lastTurnDiff) this.emit('diff', { diff: this.lastTurnDiff, source: 'codex-app-server' });
        return;
      case 'thread/tokenUsage/updated': {
        const usageModel = params.turn?.model || params.model || params.thread?.model || params.tokenUsage?.model || '';
        if (usageModel) this.activeModel = usageModel;
        const last = params.tokenUsage?.last || params.tokenUsage?.total || null;
        if (last) this.lastUsage = last;
        const ctxWin = Number(params.tokenUsage?.modelContextWindow || params.modelContextWindow || 0);
        if (ctxWin > 0) this.modelContextWindow = ctxWin;
        if (this.lastUsage) {
          const model = this.activeModel || this.config.model || '';
          const inputTokens = Number(this.lastUsage.inputTokens ?? this.lastUsage.input_tokens ?? 0);
          const cachedTokens = Number(this.lastUsage.cachedInputTokens ?? this.lastUsage.cached_tokens ?? 0);
          const outputTokens =
            Number(this.lastUsage.outputTokens ?? this.lastUsage.output_tokens ?? 0) +
            Number(this.lastUsage.reasoningOutputTokens ?? 0);
          const contextWindow = this.modelContextWindow || getContextWindow(model, { provider: 'codex' });
          const costUsd = estimateTurnCost(model, this.lastUsage, { provider: 'codex' });
          this.emit('usage', {
            inputTokens,
            cachedTokens,
            outputTokens,
            contextUsed: inputTokens,
            contextWindow,
            costUsd,
            model,
          });
        }
        return;
      }
      case 'turn/completed':
        this.#finishTurn(params.turn || {});
        return;
      case 'warning':
      case 'configWarning':
      case 'error': {
        const text = String(params.message || params.error?.message || JSON.stringify(params)).slice(0, 1000);
        if (method === 'error' && text) this.lastError = text;
        this.emit('log', { stream: method === 'error' ? 'stderr' : 'warning', text });
        return;
      }
      default:
        return;
    }
  }

  #finishTurn(turn) {
    if (!this.busy) return;
    this.busy = false;
    this.activeTurnId = null;
    if (turn?.model) this.activeModel = turn.model;
    const status = turn.status || 'completed';
    const ok = status === 'completed';
    const detailParts = [];
    if (turn.error?.message) detailParts.push(String(turn.error.message));
    if (turn.error?.codexErrorInfo) {
      const info = typeof turn.error.codexErrorInfo === 'string' ? turn.error.codexErrorInfo : JSON.stringify(turn.error.codexErrorInfo);
      if (info && !detailParts.some((d) => d.includes(info))) detailParts.push(info.slice(0, 240));
    }
    if (turn.error?.additionalDetails) {
      const add = String(turn.error.additionalDetails).slice(0, 240);
      if (add && !detailParts.some((d) => d.includes(add))) detailParts.push(add);
    }
    if (!detailParts.length && this.lastError) detailParts.push(this.lastError);
    const errText = !ok
      ? detailParts.join(' — ') || (status === 'interrupted' ? 'Interrupted by the human.' : `turn ${status}`)
      : null;
    const model = this.activeModel || this.config.model || '';
    const costUsd = estimateTurnCost(model, this.lastUsage, { provider: 'codex' });
    const contextWindow = this.modelContextWindow || getContextWindow(model, { provider: 'codex' });
    this.emit('turn_end', {
      ok,
      resultText: this.turnText,
      costUsd,
      usage: this.lastUsage,
      lastStepUsage: this.lastUsage,
      contextWindow,
      model,
      sessionId: this.sessionId,
      diff: this.lastTurnDiff,
      error: errText,
      denials: [],
    });
  }

  #onExit(code, signal, errMessage = null) {
    if (this.exited) return;
    this.exited = true;
    if (this.exitFallbackTimer) {
      clearTimeout(this.exitFallbackTimer);
      this.exitFallbackTimer = null;
    }
    this.initialized = false;
    this.threadReady = false;
    this.pendingPermissions.clear();
    const tail = this.stderrTail
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' | ')
      .slice(0, 400);
    const baseMsg = errMessage || `codex app-server exited (code ${code ?? 'null'}${signal ? `, ${signal}` : ''})`;
    const exitErr = new Error(tail && !baseMsg.includes(tail) ? `${baseMsg}: ${tail}` : baseMsg);
    for (const [id, p] of this.pendingRpc.entries()) {
      clearTimeout(p.timer);
      this.pendingRpc.delete(id);
      p.reject(exitErr);
    }
    if (this.busy) {
      this.busy = false;
      this.activeTurnId = null;
      const model = this.activeModel || this.config.model || '';
      const costUsd = estimateTurnCost(model, this.lastUsage, { provider: 'codex' });
      const contextWindow = this.modelContextWindow || getContextWindow(model, { provider: 'codex' });
      this.emit('turn_end', {
        ok: false,
        resultText: this.turnText,
        costUsd,
        usage: this.lastUsage,
        lastStepUsage: this.lastUsage,
        contextWindow,
        model,
        sessionId: this.sessionId,
        diff: this.lastTurnDiff,
        error: exitErr.message,
        denials: [],
      });
    }
    this.emit('exit', { code, signal });
  }
}
