// Generic Agent Client Protocol (ACP v1) stdio adapter for Oh My Pi (`omp acp`),
// Antigravity (`agy acp`), and custom ACP stdio agents (Gemini CLI, OpenCode, Goose, ...).
//
// Wire protocol (ACP protocolVersion 1 over newline-delimited JSON-RPC 2.0 on stdio,
// verified locally against omp 19.1.1 and agy 1.5.18):
//   client -> initialize { protocolVersion: 1, clientCapabilities: {}, clientInfo }
//   client -> session/new | session/resume | session/load { cwd, mcpServers }
//   client -> session/prompt { sessionId, prompt: [{ type: 'text', text }] }
//   client -> session/cancel { sessionId }  (notification)
//   agent  -> session/update { sessionId, update: { sessionUpdate: agent_message_chunk|tool_call|tool_call_update|... } }
//   agent  -> session/request_permission { sessionId, toolCall, options } (reverse request)
//   client -> { outcome: { outcome: 'selected', optionId } | { outcome: 'cancelled' } }
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { summarizeToolInput } from './summaries.mjs';

export function buildAcpArgs(provider, config = {}) {
  if (provider === 'omp') {
    const args = ['acp'];
    for (const d of config.addDirs || []) args.push('--add-dir', d);
    return args;
  }
  if (provider === 'antigravity') {
    const args = ['acp'];
    for (const d of config.addDirs || []) args.push('--add-dir', d);
    return args;
  }
  // Generic 'acp' provider: caller passes any subcommands/flags in config.command itself.
  return [];
}

/** Choose the best matching ACP PermissionOption for an Agent Hub allow/deny decision. */
export function pickAcpPermissionOption(options = [], decision = {}) {
  const list = Array.isArray(options) ? options : [];
  const byKind = (kind) => list.find((o) => o && o.kind === kind) || null;
  if (decision.behavior === 'allow') {
    if (decision.always) return byKind('allow_always') || byKind('allow_once') || list.find((o) => /allow/i.test(String(o?.kind || o?.optionId || ''))) || null;
    return byKind('allow_once') || byKind('allow_always') || list.find((o) => /allow/i.test(String(o?.kind || o?.optionId || ''))) || null;
  }
  return byKind('reject_once') || byKind('reject_always') || list.find((o) => /reject|deny/i.test(String(o?.kind || o?.optionId || ''))) || null;
}

function extractTextBlock(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(extractTextBlock).join('');
  if (content.type === 'text' && typeof content.text === 'string') return content.text;
  if (content.content) return extractTextBlock(content.content);
  return '';
}

function normalizeAcpToolCall(toolCall = {}) {
  const kind = String(toolCall.kind || '').toLowerCase();
  const title = String(toolCall.title || '').trim();
  const rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : {};
  const cmd = rawInput.command ?? rawInput.cmd ?? '';
  // Normalize shell/execute tool calls to 'shell' so protected.mjs reliably catches git push, cast send, etc.
  if (kind === 'execute' || kind === 'shell' || kind === 'bash' || cmd) {
    const input = { ...rawInput, command: cmd || title };
    return {
      toolName: 'shell',
      input,
      summary: summarizeToolInput('shell', input) || title,
    };
  }
  const paths = Array.isArray(toolCall.locations) ? toolCall.locations.map((l) => l.path).filter(Boolean) : [];
  if (kind === 'edit' || kind === 'write' || kind === 'delete') {
    const input = { ...rawInput, ...(paths.length ? { paths } : {}) };
    return {
      toolName: 'file_change',
      input,
      summary: summarizeToolInput('file_change', input) || title,
    };
  }
  const name = title || kind || 'tool';
  return {
    toolName: name,
    input: rawInput,
    summary: summarizeToolInput(name, rawInput) || title,
  };
}

function formatAcpDiffBlock(block) {
  const filePath = String(block.path || 'file');
  const oldLines = String(block.oldText ?? '').split(/\r?\n/);
  const newLines = String(block.newText ?? '').split(/\r?\n/);
  const out = [`--- a/${filePath}`, `+++ b/${filePath}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
  for (const l of oldLines) if (block.oldText != null) out.push(`-${l}`);
  for (const l of newLines) if (block.newText != null) out.push(`+${l}`);
  return out.join('\n');
}

export class AcpSession extends EventEmitter {
  constructor({ provider = 'acp', config, command, cwd, env, resumeSessionId = null, hubMcp = null, extraMcpServers = [], systemPrompt = '' }) {
    super();
    this.persistent = true;
    this.provider = provider;
    this.config = config;
    this.command = command;
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId || null;
    this.hubMcp = hubMcp;
    this.extraMcpServers = Array.isArray(extraMcpServers) ? extraMcpServers : [];
    this.systemPrompt = systemPrompt || '';
    this.child = null;
    this.exited = false;
    this.busy = false;
    this.initialized = false;
    this.sessionReady = false;
    this.sentInstructions = Boolean(resumeSessionId);
    this.initResult = null;
    this.nextId = 1;
    this.pendingRpc = new Map();
    this.pendingPermissions = new Map();
    this.toolTitles = new Map();
    this.toolStartedAt = new Map();
    this.availableModes = [];
    this.configOptions = [];
    this.currentModeId = '';
    this.activeModel = config.model || '';
    this.activeEffort = config.effort || '';
    this.activeApprovalMode = config.approvalMode || 'ask';
    this.stderrTail = '';
    this.exitFallbackTimer = null;
    this.turnThinking = '';
    this.lastUsage = null;
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.turnDiffs = [];
    this.startPromise = null;
  }

  get alive() {
    return Boolean(this.child) && !this.exited;
  }

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode'].includes(k));
  }

  start() {
    if (this.alive) return;
    const args = [...this.command.prefixArgs, ...buildAcpArgs(this.provider, this.config)];
    this.exited = false;
    this.initialized = false;
    this.sessionReady = false;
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

  async sendTurn(rawText, turnOpts = {}) {
    if (!this.alive) this.start();
    this.busy = true;
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.turnThinking = '';
    this.lastUsage = null;
    this.turnDiffs = [];
    this.toolTitles.clear();
    this.toolStartedAt.clear();

    try {
      await this.#ensureSession();
      const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : null;
      this.activeApprovalMode =
        overrides?.planMode === true ? 'plan' : overrides?.approvalMode || this.config.approvalMode || 'ask';
      if (overrides) {
        const nextMode = overrides.planMode === true ? 'plan' : overrides.approvalMode || null;
        if (nextMode && this.availableModes.length) {
          const wanted = this.#matchAcpMode(this.availableModes, nextMode);
          if (wanted && wanted !== this.currentModeId) {
            await this.#request('session/set_mode', { sessionId: this.sessionId, modeId: wanted }, 5000)
              .then(() => {
                this.currentModeId = wanted;
              })
              .catch(() => {});
          }
        }
        if (overrides.model && overrides.model !== this.activeModel) {
          await this.#applyModel(overrides.model);
        }
        if (overrides.effort && overrides.effort !== this.activeEffort) {
          await this.#applyEffort(overrides.effort);
        }
      }
      const hadInstructions = this.sentInstructions;
      const text =
        !hadInstructions && this.systemPrompt
          ? `<instructions>\n${this.systemPrompt}\n</instructions>\n\n${rawText}`
          : rawText;
      const prompt = [{ type: 'text', text }];
      for (const img of Array.isArray(turnOpts?.images) ? turnOpts.images : []) {
        if (img?.base64 && img?.mime) {
          prompt.push({ type: 'image', mimeType: img.mime, data: img.base64 });
        }
      }
      const res = await this.#request(
        'session/prompt',
        {
          sessionId: this.sessionId,
          prompt,
        },
        0, // prompt turns can run as long as needed (approval waits, tool runs, etc.)
      );
      if (!this.busy) return;
      this.busy = false;
      if (this.turnThinking.trim()) {
        this.emit('thinking', { text: this.turnThinking.trim() });
      }
      const stopReason = String(res?.stopReason || 'end_turn');
      const ok = stopReason !== 'cancelled' && stopReason !== 'error' && stopReason !== 'refusal';
      if (ok) this.sentInstructions = true;
      const combinedDiff = this.turnDiffs.join('\n');
      const usage = res?.usage || this.lastUsage || null;
      const model = this.activeModel || this.config.model || '';
      const costUsd = estimateTurnCost(model, usage, { provider: this.provider, preset: this.config.preset });
      const contextWindow = getContextWindow(model, { provider: this.provider, preset: this.config.preset });
      this.emit('turn_end', {
        ok,
        resultText: this.turnText,
        costUsd,
        usage,
        lastStepUsage: usage,
        contextWindow,
        model,
        sessionId: this.sessionId,
        diff: combinedDiff,
        error: ok ? null : stopReason === 'cancelled' ? 'Interrupted by the human.' : `ACP stopReason: ${stopReason}`,
        denials: [],
      });
    } catch (err) {
      if (!this.busy) return;
      this.busy = false;
      const model = this.activeModel || this.config.model || '';
      const costUsd = estimateTurnCost(model, this.lastUsage, { provider: this.provider, preset: this.config.preset });
      this.emit('turn_end', {
        ok: false,
        resultText: this.turnText,
        costUsd,
        usage: this.lastUsage,
        model,
        sessionId: this.sessionId,
        diff: this.turnDiffs.join('\n'),
        error: err.message || 'ACP turn failed',
        denials: [],
      });
    }
  }

  async #ensureSession() {
    if (this.initialized && this.sessionReady && this.sessionId) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      if (!this.initialized) {
        this.initResult = await this.#request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'agent-hub', version: '2.1.0' },
        });
        this.initialized = true;
      }
      if (!this.sessionReady) {
        const mcpServers = [];
        if (this.hubMcp) {
          mcpServers.push({ name: 'agent-hub', command: this.hubMcp.command, args: this.hubMcp.args, env: [] });
        }
        for (const extra of this.extraMcpServers) {
          if (!extra || !extra.name || extra.name === 'agent-hub') continue;
          mcpServers.push(extra);
        }
        const caps = this.initResult?.agentCapabilities || {};
        const sessCaps = caps.sessionCapabilities || caps.session_capabilities || {};
        let res = null;
        if (this.sessionId && (sessCaps.resume || caps.loadSession || caps.load_session)) {
          const method = sessCaps.resume ? 'session/resume' : 'session/load';
          try {
            res = await this.#request(method, { sessionId: this.sessionId, cwd: this.cwd, mcpServers });
            if (!res?.sessionId) res = { ...(res || {}), sessionId: this.sessionId };
          } catch {
            this.sessionId = null;
            this.sentInstructions = false;
          }
        }
        if (!res) {
          this.sentInstructions = false;
          res = await this.#request('session/new', { cwd: this.cwd, mcpServers });
        }
        this.sessionId = res?.sessionId || this.sessionId;
        this.sessionReady = true;

        // Best-effort mode selection when the ACP server advertises modes.
        const availableModes = res?.modes?.availableModes || [];
        this.availableModes = availableModes;
        this.currentModeId = res?.modes?.currentModeId || '';
        if (availableModes.length && this.config.approvalMode) {
          const wanted = this.#matchAcpMode(availableModes, this.config.approvalMode);
          if (wanted && wanted !== this.currentModeId) {
            await this.#request('session/set_mode', { sessionId: this.sessionId, modeId: wanted }, 5000)
              .then(() => {
                this.currentModeId = wanted;
              })
              .catch(() => {});
          }
        }
        // Best-effort model & effort selection when the ACP server advertises config options or session/set_model.
        const configOpts = Array.isArray(res?.configOptions) ? res.configOptions : [];
        this.configOptions = configOpts;
        const modelOpt = configOpts.find((o) => o?.category === 'model' || o?.id === 'model');
        const rawModels = Array.isArray(res?.models?.availableModels)
          ? res.models.availableModels
          : Array.isArray(modelOpt?.options)
            ? modelOpt.options
            : [];
        const availableModels = rawModels
          .map((m) => {
            if (typeof m === 'string') return { id: m, label: m };
            const id = String(m?.modelId || m?.id || m?.value || '').trim();
            if (!id) return null;
            return { id, label: String(m?.name || m?.label || id).trim() };
          })
          .filter(Boolean);
        if (res?.models?.currentModelId && !this.config.model) {
          this.activeModel = String(res.models.currentModelId);
        }
        if (this.config.model) {
          await this.#applyModel(this.config.model);
        }
        if (this.config.effort) {
          await this.#applyEffort(this.config.effort);
        }

        const info = this.initResult?.agentInfo || {};
        this.emit('session', {
          sessionId: this.sessionId,
          model: this.activeModel || this.config.model || '',
          inventory: {
            version: info.version || '',
            agent: info.name || this.provider,
            model: this.activeModel || this.config.model || '',
            cwd: this.cwd,
            permissionMode: this.config.approvalMode,
            transport: 'acp',
            ...(availableModels.length ? { availableModels } : {}),
            ...(mcpServers.length ? { mcpServers: mcpServers.map((s) => ({ name: s.name, status: 'configured' })) } : {}),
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

  async #applyModel(modelId) {
    const clean = String(modelId || '').trim();
    if (!clean) return false;
    const modelOpt = this.configOptions.find((o) => o?.category === 'model' || o?.id === 'model');
    if (modelOpt) {
      try {
        await this.#request(
          'session/set_config_option',
          { sessionId: this.sessionId, configId: modelOpt.id, value: clean },
          5000,
        );
        this.activeModel = clean;
        return true;
      } catch (err) {
        this.emit('log', { stream: 'warning', text: `ACP set_config_option(model=${clean}) failed: ${err.message}` });
      }
    }
    try {
      await this.#request('session/set_model', { sessionId: this.sessionId, modelId: clean }, 5000);
      this.activeModel = clean;
      return true;
    } catch (err) {
      this.emit('log', { stream: 'warning', text: `ACP set_model(${clean}) failed: ${err.message}` });
      return false;
    }
  }

  async #applyEffort(effort) {
    const clean = String(effort || '').trim();
    if (!clean) return false;
    const effortOpt = this.configOptions.find(
      (o) => o?.category === 'reasoning_effort' || o?.id === 'effort' || o?.id === 'reasoning_effort',
    );
    if (!effortOpt) return false;
    try {
      await this.#request(
        'session/set_config_option',
        { sessionId: this.sessionId, configId: effortOpt.id, value: clean },
        5000,
      );
      this.activeEffort = clean;
      return true;
    } catch (err) {
      this.emit('log', { stream: 'warning', text: `ACP set_config_option(effort=${clean}) failed: ${err.message}` });
      return false;
    }
  }

  #matchAcpMode(availableModes, approvalMode) {
    const ids = availableModes.map((m) => String(m.id || ''));
    const find = (re) => ids.find((id) => re.test(id)) || null;
    if (approvalMode === 'plan' || approvalMode === 'read-only') return find(/plan|read[-_]?only/i);
    if (approvalMode === 'auto-edits') return find(/accept[-_]?edits|auto[-_]?edits|edit/i);
    return find(/ask|default|code|normal/i);
  }

  respondPermission(requestId, decision) {
    const key = String(requestId);
    const rec = this.pendingPermissions.get(key);
    if (!rec) return false;
    this.pendingPermissions.delete(key);
    if (decision.interrupt) {
      this.#write({ jsonrpc: '2.0', id: rec.id, result: { outcome: { outcome: 'cancelled' } } });
      return true;
    }
    const chosen = pickAcpPermissionOption(rec.options, decision);
    const outcome = chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' };
    this.#write({ jsonrpc: '2.0', id: rec.id, result: { outcome } });
    return true;
  }

  interrupt() {
    if (!this.alive) return false;
    for (const key of [...this.pendingPermissions.keys()]) {
      this.respondPermission(key, { behavior: 'deny', interrupt: true });
    }
    if (this.sessionId) {
      this.#write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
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

  #request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new Error(`ACP (${this.provider}) process is not running`));
      const id = this.nextId++;
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pendingRpc.has(id)) return;
          this.pendingRpc.delete(id);
          reject(new Error(`ACP '${method}' timed out`));
        }, timeoutMs);
        timer.unref?.();
      }
      this.pendingRpc.set(id, { resolve, reject, timer });
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  #emitText(delta) {
    if (!delta) return;
    if (this.lastEmittedTool && this.emittedText) {
      this.turnText += '\n\n';
      this.emit('text', { delta: '\n\n' });
    }
    this.lastEmittedTool = false;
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

    if (msg.id !== undefined && !msg.method) {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      if (pending.timer) clearTimeout(pending.timer);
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
        const fullErr = extra && !base.includes(extra) ? `${base}: ${String(extra).slice(0, 400)}` : base;
        pending.reject(new Error(fullErr));
      } else pending.resolve(msg.result);
      return;
    }

    if (msg.id !== undefined && msg.method) {
      this.#onAgentRequest(msg);
      return;
    }

    if (msg.method === 'session/update') {
      this.#onSessionUpdate(msg.params?.update || {});
    }
  }

  #onAgentRequest(msg) {
    const params = msg.params || {};
    if (msg.method === 'session/request_permission') {
      const options = Array.isArray(params.options) ? params.options : [];
      // Read-only mode never prompts and denies tool permission requests outright.
      if (this.activeApprovalMode === 'read-only') {
        const reject = pickAcpPermissionOption(options, { behavior: 'deny' });
        const outcome = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' };
        this.#write({ jsonrpc: '2.0', id: msg.id, result: { outcome } });
        return;
      }
      const key = String(msg.id);
      const norm = normalizeAcpToolCall(params.toolCall || {});
      const allowAlways = options.find((o) => o?.kind === 'allow_always');
      this.pendingPermissions.set(key, { id: msg.id, options, toolCall: params.toolCall || {} });
      this.emit('permission', {
        requestId: key,
        toolName: norm.toolName,
        acpKind: params.toolCall?.kind,
        acpLocations: Array.isArray(params.toolCall?.locations) ? params.toolCall.locations.map(l => l?.path) : [],
        acpOnce: options.some(o => o?.kind === 'allow_once'),
        input: norm.input,
        summary: norm.summary,
        reason: params.toolCall?.title || '',
        suggestions: allowAlways ? [{ optionId: allowAlways.optionId }] : [],
        toolUseId: params.toolCall?.toolCallId || null,
      });
      return;
    }
    this.#write({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Agent Hub does not handle ACP client method '${msg.method}'` },
    });
  }

  #onSessionUpdate(update) {
    const kind = update.sessionUpdate || update.type || '';
    if (kind === 'agent_message_chunk') {
      const text = extractTextBlock(update.content);
      if (text) this.#emitText(text);
      return;
    }
    if (kind === 'agent_thought_chunk' || kind === 'thought_chunk' || kind === 'thinking') {
      const text = extractTextBlock(update.content ?? update.text);
      if (text) {
        this.turnThinking += text;
        this.emit('thinking_delta', { delta: text });
      }
      return;
    }
    if (kind === 'plan') {
      const entries = Array.isArray(update.entries)
        ? update.entries
        : Array.isArray(update.plan)
          ? update.plan
          : Array.isArray(update.items)
            ? update.items
            : [];
      this.emit('plan', {
        items: entries.map((e) => ({
          content: String(e?.content || e?.title || e?.step || e || ''),
          status: String(e?.status || 'pending'),
          priority: String(e?.priority || ''),
        })),
      });
      return;
    }
    if (kind === 'usage' || update.usage) {
      const u = update.usage || update;
      this.lastUsage = u;
      const model = this.activeModel || this.config.model || '';
      const inputTokens = Number(u.inputTokens ?? u.input_tokens ?? u.prompt_tokens ?? 0);
      const cachedTokens = Number(u.cachedTokens ?? u.cached_tokens ?? u.cachedInputTokens ?? 0);
      const outputTokens = Number(u.outputTokens ?? u.output_tokens ?? u.completion_tokens ?? 0);
      const contextWindow = Number(u.contextWindow || 0) || getContextWindow(model, { provider: this.provider, preset: this.config.preset });
      const costUsd = estimateTurnCost(model, u, { provider: this.provider, preset: this.config.preset });
      this.emit('usage', { inputTokens, cachedTokens, outputTokens, contextUsed: inputTokens, contextWindow, costUsd, model });
      if (kind === 'usage') return;
    }
    if (kind === 'tool_call') {
      this.lastEmittedTool = true;
      const norm = normalizeAcpToolCall(update);
      const id = update.toolCallId || update.id || '';
      if (id) {
        this.toolTitles.set(id, norm.toolName);
        this.toolStartedAt.set(id, Date.now());
      }
      this.emit('tool', {
        id,
        name: norm.toolName,
        input: norm.input,
        summary: norm.summary,
      });
      return;
    }
    if (kind === 'tool_call_update') {
      const content = Array.isArray(update.content) ? update.content : [];
      const textBlocks = [];
      let fileEdit = null;
      for (const block of content) {
        if (block && block.type === 'diff') {
          const patch = formatAcpDiffBlock(block);
          this.turnDiffs.push(patch);
          this.emit('diff', { diff: this.turnDiffs.join('\n'), source: 'acp' });
          const additions = block.newText != null ? String(block.newText).split(/\r?\n/).length : 0;
          const deletions = block.oldText != null ? String(block.oldText).split(/\r?\n/).length : 0;
          fileEdit = { path: String(block.path || ''), additions, deletions };
        } else if (block) {
          textBlocks.push(block);
        }
      }
      const outText = extractTextBlock(textBlocks);
      const id = update.toolCallId || update.id || '';
      if (outText) {
        this.emit('output', {
          id,
          tool: this.toolTitles.get(id) || update.title || 'tool',
          stream: update.status === 'failed' ? 'stderr' : 'stdout',
          text: outText,
        });
      }
      if (update.status === 'completed' || update.status === 'failed') {
        const startedAt = id ? this.toolStartedAt.get(id) : null;
        const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
        this.emit('tool_result', {
          id,
          ok: update.status === 'completed',
          summary: outText.slice(0, 300),
          output: outText.slice(0, 2000),
          durationMs,
          ...(fileEdit ? { fileEdit } : {}),
        });
      }
    }
  }

  #onExit(code, signal, errMessage = null) {
    if (this.exited) return;
    this.exited = true;
    if (this.exitFallbackTimer) {
      clearTimeout(this.exitFallbackTimer);
      this.exitFallbackTimer = null;
    }
    this.initialized = false;
    this.sessionReady = false;
    this.pendingPermissions.clear();
    const tail = this.stderrTail
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' | ')
      .slice(0, 400);
    const baseMsg = errMessage || `${this.provider} ACP exited (code ${code ?? 'null'}${signal ? `, ${signal}` : ''})`;
    const exitErr = new Error(tail && !baseMsg.includes(tail) ? `${baseMsg}: ${tail}` : baseMsg);
    for (const [id, p] of this.pendingRpc.entries()) {
      if (p.timer) clearTimeout(p.timer);
      this.pendingRpc.delete(id);
      p.reject(exitErr);
    }
    if (this.busy) {
      this.busy = false;
      const model = this.activeModel || this.config.model || '';
      const costUsd = estimateTurnCost(model, this.lastUsage, { provider: this.provider, preset: this.config.preset });
      this.emit('turn_end', {
        ok: false,
        resultText: this.turnText,
        costUsd,
        usage: this.lastUsage,
        lastStepUsage: this.lastUsage,
        contextWindow: getContextWindow(model, { provider: this.provider, preset: this.config.preset }),
        model,
        sessionId: this.sessionId,
        diff: this.turnDiffs.join('\n'),
        error: exitErr.message,
        denials: [],
      });
    }
    this.emit('exit', { code, signal });
  }
}
