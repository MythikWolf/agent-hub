import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  SUPPORTED_RULES_FILES,
  SUPPORTED_SETUP_CLIENTS,
  initRulesFile,
  installGitGuard,
  isClientConfigured,
  listSetupClients,
  removeTomlSection,
  setupClients,
  upsertTomlSection,
} from '../cli.mjs';
import { buildAgentCard } from '../src/a2a.mjs';
import { VERSION, loadConfig, resolveDefaultDataDir } from '../src/config.mjs';
import { PRESETS } from '../src/presets.mjs';
import { EVERYDAY_CLIENT_ORDER } from '../src/setup-clients.mjs';
import { HubDB, extractReplayCsp, leasePatternsOverlap, normalizeLeasePath, pathMatchesLeasePattern } from '../src/db.mjs';
import {
  LATEST_MCP_VERSION,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_TOOLS,
  SUPPORTED_MCP_VERSIONS,
} from '../src/mcp-core.mjs';
import { validateWebhookUrl } from '../src/notify.mjs';
import {
  CURATED_HUB_TOOL_NAMES,
  OpenAICompatSession,
  buildOpenAiTools,
} from '../src/runners/adapters/openai-compat.mjs';
import { Keychain, memoryBackend } from '../src/runners/keychain.mjs';
import { ACP_PRESETS, CLI_PRESETS, MODEL_PRESETS } from '../src/runners/presets.mjs';
import { normalizeAgentConfig } from '../src/runners/schema.mjs';
import { checkTerms } from '../src/runners/terms.mjs';
import { renderSwarmGraph } from '../src/public/assets/graph.js';
import { renderAttentionStrip, renderMcpInspector } from '../src/public/assets/inspector.js';
import { createKeyRegistry, formatKeyCombo, parseKeyCombo } from '../src/public/assets/keys.js';
import { parseDiffLines } from '../src/public/assets/kitchen.js';
import { isSoundEnabled, playCue, setSoundEnabled } from '../src/public/assets/sound.js';
import { buildAboutDiagnosticsMarkdown, formatUptime } from '../src/public/assets/settings.js';
import { matchSlashCommands, parseSlashCommand } from '../src/public/assets/slash.js';
import {
  PLAYBOOK_TEMPLATES,
  buildConnectSnippet,
  renderPlaybookCards,
  renderScopesKanban,
} from '../src/public/assets/views.js';
import { compareSemver, createHubServer } from '../src/server.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');
const STDIO_PATH = path.join(ROOT_DIR, 'mcp-stdio.mjs');

function extractExactTagBodies(html, tagName) {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const bodies = [];
  let pos = 0;
  while (pos < html.length) {
    const start = html.indexOf(openTag, pos);
    if (start === -1) break;
    const contentStart = start + openTag.length;
    const end = html.indexOf(closeTag, contentStart);
    if (end === -1) break;
    bodies.push(html.slice(contentStart, end));
    pos = end + closeTag.length;
  }
  return bodies;
}

function stripHtmlComments(input) {
  let s = String(input);
  let prev;
  do {
    prev = s;
    const start = s.indexOf('<!--');
    if (start === -1) break;
    const end = s.indexOf('-->', start + 4);
    if (end === -1) break;
    s = s.slice(0, start) + s.slice(end + 3);
  } while (s !== prev);
  return s;
}

function extractParsedUrls(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s)"'<>]+/g) || [];
  const out = [];
  for (const raw of matches) {
    try {
      out.push(new URL(raw));
    } catch {
      /* ignore non-URL tokens */
    }
  }
  return out;
}

async function startTestHub(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v2-'));
  const token = 'ahub_v2_test_token_0123456789abcdef0123456789ab';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir: extra.rootDir || fs.mkdtempSync(path.join(dataDir, 'project-')),
    token,
    seed: true,
    bridgeEnabled: false,
    runnersEnabled: false,
    secretKeychain: new Keychain({ backend: memoryBackend() }),
    ...extra,
  });
  const { url } = await hub.listen();
  const bearer = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const owner = { Cookie: cookie, 'Content-Type': 'application/json' };

  async function mcpRpc(method, params = {}, opts = {}) {
    const reqHeaders = {
      ...(opts.headers || bearer),
      ...(opts.sid ? { 'Mcp-Session-Id': opts.sid } : {}),
      ...(opts.protocolVersion ? { 'MCP-Protocol-Version': opts.protocolVersion } : {}),
    };
    const qs = opts.agent ? `?agent=${encodeURIComponent(opts.agent)}` : '';
    const res = await fetch(`${url}/mcp${qs}`, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: opts.id ?? 1, method, params }),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, headers: res.headers, json };
  }

  return {
    hub,
    url,
    dataDir,
    token,
    bearer,
    owner,
    mcpRpc,
    async cleanup() {
      await hub.close();
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. MCP 2026-07-28, Annotations/OutputSchema, Templates, Subscribe, Complete & SEP-1865 Apps
// ---------------------------------------------------------------------------

test('v2 MCP 2026-07-28: server/discover, -32022 version errors, stateless /mcp, 27 annotated tools, templates, subscribe, complete, MCP App & hub_session_start', async () => {
  const ctx = await startTestHub();
  try {
    // 1a. Stateless server/discover (2026-07-28) without Mcp-Session-Id
    const disc = await ctx.mcpRpc('server/discover', { clientInfo: { name: 'v2-verifier' } }, { agent: 'claude' });
    assert.equal(disc.status, 200);
    assert.equal(disc.headers.get('mcp-session-id'), null, 'stateless server/discover must not force a session id');
    assert.equal(disc.headers.get('mcp-protocol-version'), LATEST_MCP_VERSION);
    assert.equal(disc.json.result.resultType, 'complete');
    assert.deepEqual(disc.json.result.supportedVersions, SUPPORTED_MCP_VERSIONS);
    assert.equal(disc.json.result.capabilities.resources.subscribe, true);
    assert.ok(disc.json.result.capabilities.completions);
    assert.deepEqual(
      disc.json.result.capabilities.extensions['io.modelcontextprotocol/ui'].mimeTypes,
      [MCP_APP_MIME_TYPE],
    );
    assert.equal(disc.json.result.serverInfo.version, VERSION);

    // 1b. Invalid MCP-Protocol-Version header -> HTTP 400 + JSON-RPC -32022 UnsupportedProtocolVersionError
    const badHdr = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '1999-01-01', id: 77 });
    assert.equal(badHdr.status, 400);
    assert.equal(badHdr.json.id, 77);
    assert.equal(badHdr.json.error.code, -32022);
    assert.match(badHdr.json.error.message, /UnsupportedProtocolVersionError/);
    assert.equal(badHdr.json.error.data.requested, '1999-01-01');
    assert.deepEqual(badHdr.json.error.data.supported, SUPPORTED_MCP_VERSIONS);

    // Invalid protocolVersion inside initialize params -> JSON-RPC -32022
    const badInit = await ctx.mcpRpc('initialize', { protocolVersion: '2020-01-01' }, { id: 78 });
    assert.equal(badInit.json.error.code, -32022);
    assert.match(badInit.json.error.message, /UnsupportedProtocolVersionError/);

    // Invalid protocolVersion inside _meta -> JSON-RPC -32022
    const badMeta = await ctx.mcpRpc(
      'ping',
      { _meta: { 'io.modelcontextprotocol/protocolVersion': '2019-12-31' } },
      { id: 79 },
    );
    assert.equal(badMeta.json.error.code, -32022);

    // 1c. Stateless /mcp call with MCP-Protocol-Version: 2026-07-28 and NO Mcp-Session-Id
    const statelessTools = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '2026-07-28', id: 2 });
    assert.equal(statelessTools.status, 200);
    assert.equal(statelessTools.headers.get('mcp-session-id'), null, 'stateless 2026-07-28 must not require or issue Mcp-Session-Id');
    assert.equal(statelessTools.headers.get('mcp-protocol-version'), '2026-07-28');
    assert.equal(statelessTools.json.result.resultType, 'complete');
    assert.equal(statelessTools.json.result.ttlMs, 3600000);
    assert.equal(statelessTools.json.result.cacheScope, 'private');
    assert.equal(statelessTools.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    assert.equal(statelessTools.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.version, VERSION);

    // 1d. All 45 tools have title + annotations + outputSchema
    const tools = statelessTools.json.result.tools;
    assert.equal(tools.length, 45, `expected exactly 45 MCP tools, got ${tools.length}`);
    for (const tool of tools) {
      assert.equal(typeof tool.title, 'string', `${tool.name} missing title`);
      assert.ok(tool.title.trim().length > 0, `${tool.name} title empty`);
      assert.ok(tool.annotations && typeof tool.annotations === 'object', `${tool.name} missing annotations`);
      assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', `${tool.name} readOnlyHint`);
      assert.equal(typeof tool.annotations.destructiveHint, 'boolean', `${tool.name} destructiveHint`);
      assert.equal(typeof tool.annotations.idempotentHint, 'boolean', `${tool.name} idempotentHint`);
      assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint must be false`);
      assert.ok(tool.outputSchema && tool.outputSchema.type === 'object', `${tool.name} missing object outputSchema`);
      assert.ok(tool.outputSchema.properties && Object.keys(tool.outputSchema.properties).length > 0, `${tool.name} outputSchema.properties`);
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get('hub_overview')._meta?.ui?.resourceUri, MCP_APP_RESOURCE_URI);
    assert.equal(byName.get('hub_session_start')._meta?.ui?.resourceUri, MCP_APP_RESOURCE_URI);

    // 1e. SEP-1865 MCP App ui://agent-hub/live-room resource listing & read with strict empty CSP domains
    const resList = await ctx.mcpRpc('resources/list', {}, { protocolVersion: '2026-07-28' });
    assert.equal(resList.json.result.resultType, 'complete');
    assert.equal(resList.json.result.ttlMs, 300000);
    assert.equal(resList.json.result.cacheScope, 'private');
    assert.equal(resList.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    const appEntry = resList.json.result.resources.find((r) => r.uri === MCP_APP_RESOURCE_URI);
    assert.ok(appEntry, 'ui://agent-hub/live-room must be listed in resources/list');
    assert.equal(appEntry.mimeType, MCP_APP_MIME_TYPE);
    assert.deepEqual(appEntry._meta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });

    const appRead = await ctx.mcpRpc(
      'resources/read',
      { uri: MCP_APP_RESOURCE_URI },
      { protocolVersion: '2026-07-28' },
    );
    assert.equal(appRead.status, 200);
    assert.equal(appRead.json.result.resultType, 'complete');
    assert.equal(appRead.json.result.ttlMs, 3600000);
    assert.equal(appRead.json.result.cacheScope, 'private');
    assert.equal(appRead.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    const appContent = appRead.json.result.contents[0];
    assert.equal(appContent.uri, MCP_APP_RESOURCE_URI);
    assert.equal(appContent.mimeType, MCP_APP_MIME_TYPE);
    assert.deepEqual(appContent._meta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });
    assert.match(appContent.text, /<!doctype html>/i);
    assert.match(appContent.text, /ui\/initialize/);
    assert.match(appContent.text, /ui\/notifications\/tool-result/);

    // 1f. Seed messages, thread, finding, memory, and test resources/templates/list + resources/read templates
    const postRoot = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'claude', body: 'Template check @codex' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(postRoot.json.result.resultType, 'complete');
    assert.equal(postRoot.json.result.isError, false);
    assert.equal(postRoot.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    const rootSeq = postRoot.json.result.structuredContent.message.seq;

    const toolErr = await ctx.mcpRpc(
      'tools/call',
      { name: 'nonexistent_mcp_tool', arguments: {} },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(toolErr.json.result.resultType, 'complete');
    assert.equal(toolErr.json.result.isError, true);
    assert.equal(toolErr.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'codex', reply_to: rootSeq, body: 'Thread reply ok' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_finding_log', arguments: { project: 'alpha-proj', kind: 'decision', title: 'Use WAL mode', owner: 'claude' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_memory_save', arguments: { agent: 'codex', scope: 'private', content: 'Prefer zero-dep tests' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );

    const tplList = await ctx.mcpRpc('resources/templates/list', {}, { protocolVersion: '2026-07-28' });
    assert.equal(tplList.json.result.resultType, 'complete');
    assert.equal(tplList.json.result.ttlMs, 3600000);
    assert.equal(tplList.json.result.cacheScope, 'private');
    assert.equal(tplList.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    const templateUris = tplList.json.result.resourceTemplates.map((t) => t.uriTemplate);
    assert.deepEqual(templateUris, [
      'hub://channels/{channel}/messages',
      'hub://threads/{seq}',
      'hub://agents/{agent}',
      'hub://projects/{project}/findings',
    ]);

    const chRead = await ctx.mcpRpc('resources/read', { uri: 'hub://channels/work/messages' }, { protocolVersion: '2026-07-28' });
    assert.equal(chRead.json.result.resultType, 'complete');
    assert.equal(chRead.json.result.ttlMs, 0);
    assert.equal(chRead.json.result.cacheScope, 'private');
    assert.equal(chRead.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    const chPayload = JSON.parse(chRead.json.result.contents[0].text);
    assert.equal(chPayload.channel, 'work');
    assert.ok(chPayload.messages.some((m) => m.seq === rootSeq));

    const promptsList = await ctx.mcpRpc('prompts/list', {}, { protocolVersion: '2026-07-28' });
    assert.equal(promptsList.json.result.resultType, 'complete');
    assert.equal(promptsList.json.result.ttlMs, 3600000);
    assert.equal(promptsList.json.result.cacheScope, 'private');
    assert.equal(promptsList.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    assert.ok(promptsList.json.result.prompts.length >= 2);

    const promptSync = await ctx.mcpRpc('prompts/get', { name: 'hub_sync', arguments: { agent: 'claude' } }, { protocolVersion: '2026-07-28' });
    assert.equal(promptSync.json.result.resultType, 'complete');
    assert.equal(promptSync.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    assert.ok(Array.isArray(promptSync.json.result.messages) && promptSync.json.result.messages.length === 1);

    const promptHandoff = await ctx.mcpRpc('prompts/get', { name: 'handoff', arguments: { target_agent: 'codex' } }, { protocolVersion: '2026-07-28' });
    assert.equal(promptHandoff.json.result.resultType, 'complete');
    assert.equal(promptHandoff.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    assert.ok(Array.isArray(promptHandoff.json.result.messages) && promptHandoff.json.result.messages.length === 1);

    const threadRead = await ctx.mcpRpc('resources/read', { uri: `hub://threads/${rootSeq}` }, { protocolVersion: '2026-07-28' });
    const threadPayload = JSON.parse(threadRead.json.result.contents[0].text);
    assert.equal(threadPayload.root.seq, rootSeq);
    assert.equal(threadPayload.replies.length, 1);

    const agentRead = await ctx.mcpRpc('resources/read', { uri: 'hub://agents/claude' }, { protocolVersion: '2026-07-28' });
    const agentPayload = JSON.parse(agentRead.json.result.contents[0].text);
    assert.equal(agentPayload.agent.id, 'claude');

    const projRead = await ctx.mcpRpc('resources/read', { uri: 'hub://projects/alpha-proj/findings' }, { protocolVersion: '2026-07-28' });
    const projPayload = JSON.parse(projRead.json.result.contents[0].text);
    assert.equal(projPayload.project, 'alpha-proj');
    assert.equal(projPayload.count, 1);
    assert.equal(projPayload.findings[0].title, 'Use WAL mode');

    // 1g. completion/complete for channels, agents, projects, seq
    const compCh = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/resource', uri: 'hub://channels/{channel}/messages' }, argument: { name: 'channel', value: 'wo' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.equal(compCh.json.result.resultType, 'complete');
    assert.equal(compCh.json.result._meta?.['io.modelcontextprotocol/serverInfo']?.name, 'agent-hub');
    assert.ok(compCh.json.result.completion.values.includes('work'));
    assert.equal(compCh.json.result.completion.hasMore, false);

    const compAgent = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/prompt', name: 'handoff' }, argument: { name: 'target_agent', value: 'cl' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.ok(compAgent.json.result.completion.values.includes('claude'));

    const compProj = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/resource', uri: 'hub://projects/{project}/findings' }, argument: { name: 'project', value: 'alpha' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.ok(compProj.json.result.completion.values.includes('alpha-proj'));

    // 1h. resources/subscribe + live notifications/resources/updated over GET /mcp SSE
    const initSess = await ctx.mcpRpc('initialize', { protocolVersion: '2026-07-28' }, { agent: 'codex' });
    assert.equal(initSess.status, 200);
    const sid = initSess.headers.get('mcp-session-id');
    assert.ok(sid);

    const badSub = await ctx.mcpRpc('resources/subscribe', { uri: 'hub://nonexistent/foo' }, { sid, protocolVersion: '2026-07-28' });
    assert.equal(badSub.json.error.code, -32602);

    const goodSub = await ctx.mcpRpc('resources/subscribe', { uri: 'hub://channels/general/messages' }, { sid, protocolVersion: '2026-07-28' });
    assert.deepEqual(goodSub.json.result, {});

    const sseAbort = new AbortController();
    const mcpStreamRes = await fetch(`${ctx.url}/mcp`, {
      headers: { Authorization: `Bearer ${ctx.token}`, 'Mcp-Session-Id': sid },
      signal: AbortSignal.any([sseAbort.signal, AbortSignal.timeout(5000)]),
    });
    assert.equal(mcpStreamRes.status, 200);
    const reader = mcpStreamRes.body.pipeThrough(new TextDecoderStream()).getReader();

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'general', from: 'claude', body: 'Trigger subscribe update' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );

    let streamBuf = '';
    while (!streamBuf.includes('notifications/resources/updated')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      streamBuf += value;
    }
    sseAbort.abort();
    assert.match(streamBuf, /retry: 3000/);
    assert.match(streamBuf, /id: \d+/);
    assert.match(streamBuf, /"method":"notifications\/resources\/updated"/);
    assert.match(streamBuf, /hub:\/\/channels\/general\/messages/);

    const unsub = await ctx.mcpRpc('resources/unsubscribe', { uri: 'hub://channels/general/messages' }, { sid, protocolVersion: '2026-07-28' });
    assert.deepEqual(unsub.json.result, {});

    // 1i. hub_session_start atomic bootstrap
    const boot = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_session_start',
        arguments: { agent: 'codex', focus: 'Verifying v2 bootstrap', client: 'codex', status: 'working' },
      },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(boot.json.result.isError, false);
    const sc = boot.json.result.structuredContent;
    assert.equal(sc.version, VERSION);
    assert.equal(sc.you, 'codex');
    assert.ok(sc.unread_mentions_count >= 1, 'codex should see unread mention from claude');
    assert.ok(Array.isArray(sc.recent_messages) && sc.recent_messages.length >= 1);
    assert.ok(Array.isArray(sc.agents) && sc.agents.some((a) => a.id === 'codex' && a.focus === 'Verifying v2 bootstrap'));
    assert.ok(Array.isArray(sc.channels));
    assert.ok(Array.isArray(sc.active_claims));
    assert.ok(Array.isArray(sc.ready_claims));
    assert.ok(Array.isArray(sc.pending_proposals));
    assert.ok(Array.isArray(sc.pending_acks));
    assert.ok(sc.memory.some((m) => m.content.includes('Prefer zero-dep tests')));
    assert.equal(typeof sc.attention_count, 'number');

    // Public config exposes v2 metadata
    const pubCfg = await (await fetch(`${ctx.url}/api/config/public`, { headers: ctx.bearer })).json();
    assert.equal(pubCfg.a2aCardUrl, '/.well-known/agent-card.json');
    assert.deepEqual(pubCfg.mcpProtocolVersions, SUPPORTED_MCP_VERSIONS);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. A2A v1.0 Discovery & JSON-RPC Bridge
// ---------------------------------------------------------------------------

test('v2 A2A v1.0: agent-card.json + agent.json alias, auth-gated agents.json, and POST /a2a/v1 message/send & tasks/get', async () => {
  const ctx = await startTestHub();
  try {
    // Public A2A Agent Card + alias (no auth required, zero secrets)
    const cardRes = await fetch(`${ctx.url}/.well-known/agent-card.json`);
    assert.equal(cardRes.status, 200);
    const card = await cardRes.json();
    assert.equal(card.version, VERSION);
    assert.equal(card.supportedInterfaces[0].url, `${ctx.url}/a2a/v1`);
    assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
    assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
    assert.equal(card.securitySchemes.bearerAuth.type, 'http');
    assert.equal(card.securitySchemes.bearerAuth.scheme, 'bearer');
    assert.ok(Array.isArray(card.skills) && card.skills.length >= 4);
    assert.ok(!JSON.stringify(card).includes(ctx.token), 'agent card must never leak bearer token');

    const aliasRes = await fetch(`${ctx.url}/.well-known/agent.json`);
    assert.equal(aliasRes.status, 200);
    assert.deepEqual(await aliasRes.json(), card);

    // Auth-gated /.well-known/agents.json
    assert.equal((await fetch(`${ctx.url}/.well-known/agents.json`)).status, 401);
    const dirRes = await fetch(`${ctx.url}/.well-known/agents.json`, { headers: ctx.bearer });
    assert.equal(dirRes.status, 200);
    const dir = await dirRes.json();
    assert.equal(dir.protocolVersion, '1.0');
    assert.ok(Array.isArray(dir.agents) && dir.count === dir.agents.length);

    // Auth-gated POST /a2a/v1
    assert.equal(
      (await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: {} }),
      })).status,
      401,
    );

    // message/send posts a real message to #work
    const sendRes = await fetch(`${ctx.url}/a2a/v1?agent=gemini`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'message/send',
        params: {
          contextId: 'work',
          message: {
            role: 'ROLE_AGENT',
            parts: [{ text: 'A2A handoff for @codex: schema looks clean.' }],
            metadata: { subject: 'A2A Sync', kind: 'handoff' },
          },
        },
      }),
    });
    assert.equal(sendRes.status, 200);
    const sent = await sendRes.json();
    assert.equal(sent.result.status.state, 'TASK_STATE_COMPLETED');
    assert.equal(sent.result.contextId, 'work');
    assert.equal(sent.result.metadata.sender, 'gemini');
    assert.ok(sent.result.metadata.mentions.includes('codex'));
    const taskId = sent.result.id;
    assert.match(taskId, /^\d+$/);

    // tasks/get by task id reads that message back
    const getById = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tasks/get', params: { id: taskId } }),
      })
    ).json();
    assert.equal(getById.result.id, taskId);
    assert.equal(getById.result.status.state, 'TASK_STATE_COMPLETED');
    assert.equal(getById.result.history.length, 1);
    assert.match(getById.result.history[0].parts[0].text, /A2A handoff for @codex/);

    // tasks/get by channel reads channel history
    const getByChan = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tasks/get', params: { channel: 'work', historyLength: 10 } }),
      })
    ).json();
    assert.equal(getByChan.result.contextId, 'work');
    assert.ok(getByChan.result.history.some((m) => m.metadata.seq === Number(taskId)));

    // Unknown A2A method returns -32601
    const unknown = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tasks/nope', params: {} }),
      })
    ).json();
    assert.equal(unknown.error.code, -32601);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Proposal Approval Gate + Attention Inbox + Ack Receipts
// ---------------------------------------------------------------------------

test('v2 Proposal Approval Gate: hub_propose(wait:true) parks and wakes in <1s on /decide, attention inbox updates cleanly, scoped tokens blocked', async () => {
  const ctx = await startTestHub();
  try {
    // 3a. Mint a scoped token for @claude to verify agents cannot self-approve proposals
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'v2-proposal-test' }),
      })
    ).json();
    const scopedHeaders = { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' };

    // 3b. Fire hub_propose(wait:true) and verify it parks cleanly
    const proposePromise = ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_propose',
        arguments: {
          channel: 'work',
          title: 'Migrate claims table to glob leases',
          body: 'Additive columns only; zero downtime.',
          files: ['src/db.mjs'],
          wait: true,
          timeout_seconds: 15,
        },
      },
      { headers: scopedHeaders, protocolVersion: '2026-07-28', id: 40 },
    );

    // Wait briefly until the pending proposal appears in GET /api/attention
    let pendingProposal = null;
    for (let i = 0; i < 40; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      pendingProposal = att.proposals.find((p) => p.subject === 'Migrate claims table to glob leases');
      if (pendingProposal) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(pendingProposal, 'GET /api/attention must surface pending proposal before decision');
    assert.equal(pendingProposal.proposal_status, 'pending');
    assert.ok(ctx.hub.runtime.getActiveWaiters().has('claude'), 'proposing agent should be parked in active waiters');

    // Scoped agent token MUST NOT be allowed to decide proposals (REST 403 & MCP isError)
    const selfRest = await fetch(`${ctx.url}/api/messages/${pendingProposal.seq}/decide`, {
      method: 'POST',
      headers: scopedHeaders,
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(selfRest.status, 403);
    const selfMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_decide', arguments: { seq: pendingProposal.seq, decision: 'approved' } },
      { headers: scopedHeaders, protocolVersion: '2026-07-28', id: 41 },
    );
    assert.equal(selfMcp.json.result.isError, true);

    // 3c. Human approves via POST /api/messages/:seq/decide -> wakes parked hub_propose in <1s
    const t0 = Date.now();
    const decideRes = await fetch(`${ctx.url}/api/messages/${pendingProposal.seq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'approved', note: 'Looks solid, proceed!' }),
    });
    assert.equal(decideRes.status, 200);
    const decidedData = await decideRes.json();
    assert.equal(decidedData.decision, 'approved');

    const woke = await proposePromise;
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 1000, `hub_propose(wait:true) must wake in <1s, took ${elapsedMs}ms`);
    assert.equal(woke.status, 200);
    assert.equal(woke.json.result.isError, false);
    const sc = woke.json.result.structuredContent;
    assert.equal(sc.waited, true);
    assert.equal(sc.decided, true);
    assert.equal(sc.decision, 'approved');
    assert.equal(sc.decision_note, 'Looks solid, proceed!');
    assert.equal(sc.decided_by, 'human');

    // 3d. GET /api/attention clears the decided proposal
    const attAfter = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
    assert.equal(
      attAfter.proposals.some((p) => p.seq === pendingProposal.seq),
      false,
      'decided proposal must be cleared from GET /api/attention',
    );

    // 3e. Also verify changes_requested wakes parked hub_propose in <1s
    const propose2 = ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_propose',
        arguments: {
          channel: 'work',
          from: 'codex',
          title: 'Refactor auth middleware',
          body: 'Splitting middleware into two files.',
          wait: true,
          timeout_seconds: 15,
        },
      },
      { protocolVersion: '2026-07-28', agent: 'codex', id: 42 },
    );

    let prop2 = null;
    for (let i = 0; i < 40; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      prop2 = att.proposals.find((p) => p.subject === 'Refactor auth middleware');
      if (prop2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(prop2);

    const t1 = Date.now();
    const reqChanges = await fetch(`${ctx.url}/api/messages/${prop2.seq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'changes_requested', note: 'Keep cookie helper intact' }),
    });
    assert.equal(reqChanges.status, 200);
    const woke2 = await propose2;
    assert.ok(Date.now() - t1 < 1000, 'changes_requested must wake in <1s');
    assert.equal(woke2.json.result.structuredContent.decision, 'changes_requested');
    assert.equal(woke2.json.result.structuredContent.decision_note, 'Keep cookie helper intact');

    // 3f. ack_required surfaces in recipient's attention.pending_acks (never nagging sender) and clears once acknowledged
    const ackPost = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({
          channel: 'work',
          sender: 'human',
          to: ['codex'],
          body: '@codex please confirm release checklist',
          ack_required: true,
        }),
      })
    ).json();
    const attAckHuman = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
    assert.equal(
      attAckHuman.pending_acks.some((m) => m.seq === ackPost.message.seq),
      false,
      'sender (human) must not be nagged by their own ack_required message',
    );
    const attAckCodexBefore = await (await fetch(`${ctx.url}/api/attention?agent=codex`, { headers: ctx.owner })).json();
    assert.ok(attAckCodexBefore.pending_acks.some((m) => m.seq === ackPost.message.seq));

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_react', arguments: { seq: ackPost.message.seq, reaction: 'ack', agent: 'codex' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    const attAckCodexAfter = await (await fetch(`${ctx.url}/api/attention?agent=codex`, { headers: ctx.owner })).json();
    assert.equal(attAckCodexAfter.pending_acks.some((m) => m.seq === ackPost.message.seq), false);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. Glob-Aware File Leases & Scope Dependency DAG
// ---------------------------------------------------------------------------

test('v2 Glob Leases & Scope DAG: overlapping exclusive claim returns 409, /claims/check flags conflicts, /claims/ready respects depends_on', async () => {
  // Unit assertions on exported glob lease helpers
  assert.equal(normalizeLeasePath('./src\\auth//login.mjs'), 'src/auth/login.mjs');
  assert.equal(pathMatchesLeasePattern('src/auth/login.mjs', 'src/auth/**'), true);
  assert.equal(pathMatchesLeasePattern('src/auth/nested/jwt.mjs', 'src/auth/**'), true);
  assert.equal(pathMatchesLeasePattern('src/billing/pay.mjs', 'src/auth/**'), false);
  assert.equal(leasePatternsOverlap('src/auth/**', 'src/auth/login.mjs'), true);
  assert.equal(leasePatternsOverlap('src/auth/**', 'src/billing/**'), false);

  const ctx = await startTestHub();
  try {
    // 4a. @claude acquires exclusive glob lease on src/auth/**
    const claudeClaim = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_claim',
        arguments: {
          scope_key: 'auth:core',
          project: 'web',
          target: 'Auth core refactor',
          owner: 'claude',
          paths: ['src/auth/**'],
          mode: 'exclusive',
          priority: 'high',
        },
      },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(claudeClaim.json.result.isError, false);
    assert.equal(claudeClaim.json.result.structuredContent.ok, true);
    assert.deepEqual(claudeClaim.json.result.structuredContent.claim.paths, ['src/auth/**']);

    // 4b. @codex tries to claim overlapping src/auth/login.mjs -> HTTP 409 Conflict!
    const restConflict = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'auth:login',
        project: 'web',
        target: 'Login handler',
        owner: 'codex',
        paths: ['src/auth/login.mjs'],
      }),
    });
    assert.equal(restConflict.status, 409);
    const conflictJson = await restConflict.json();
    assert.equal(conflictJson.ok, false);
    assert.equal(conflictJson.conflict, true);
    assert.equal(conflictJson.owner, 'claude');
    assert.deepEqual(conflictJson.overlapping_paths, ['src/auth/login.mjs']);

    // Same conflict surfaced via MCP hub_claim
    const mcpConflict = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_claim',
        arguments: {
          scope_key: 'auth:login-mcp',
          target: 'Login MCP',
          owner: 'codex',
          paths: ['src/auth/login.mjs'],
        },
      },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(mcpConflict.json.result.structuredContent.conflict, true);
    assert.equal(mcpConflict.json.result.structuredContent.owner, 'claude');

    // Non-overlapping claim by @codex succeeds
    const nonOverlap = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'billing:ui',
        project: 'web',
        target: 'Billing panel',
        owner: 'codex',
        paths: ['src/billing/**'],
      }),
    });
    assert.equal(nonOverlap.status, 200);

    // 4c. GET /api/claims/check & MCP hub_claim_check report conflict for @codex, clear for @claude
    const checkCodex = await (
      await fetch(`${ctx.url}/api/claims/check?files=src/auth/login.mjs,src/docs/readme.md&agent=codex`, {
        headers: ctx.bearer,
      })
    ).json();
    assert.equal(checkCodex.ok, false);
    assert.equal(checkCodex.conflict, true);
    assert.equal(checkCodex.conflicts.length, 1);
    assert.equal(checkCodex.conflicts[0].file, 'src/auth/login.mjs');
    assert.equal(checkCodex.conflicts[0].owner, 'claude');
    assert.equal(checkCodex.conflicts[0].matched_pattern, 'src/auth/**');

    const checkSelf = await (
      await fetch(`${ctx.url}/api/claims/check?files=src/auth/login.mjs&agent=claude`, {
        headers: ctx.bearer,
      })
    ).json();
    assert.equal(checkSelf.ok, true);
    assert.equal(checkSelf.conflict, false);
    assert.equal(checkSelf.conflicts.length, 0);

    const mcpCheck = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_check', arguments: { files: ['src/auth/session.mjs'], agent: 'codex' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(mcpCheck.json.result.structuredContent.conflict, true);

    // 4d. Scope Dependency DAG: downstream scope excluded from ready until upstream is released as `done`
    const downstream = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'auth:e2e-tests',
        project: 'web',
        target: 'Auth E2E tests',
        owner: 'gemini',
        paths: ['test/auth/**'],
        depends_on: ['auth:core'],
        priority: 'urgent',
      }),
    });
    assert.equal(downstream.status, 200);

    const readyBeforeRest = await (await fetch(`${ctx.url}/api/claims/ready`, { headers: ctx.bearer })).json();
    assert.ok(readyBeforeRest.ready_keys.includes('auth:core'), 'upstream scope must be ready');
    assert.ok(!readyBeforeRest.ready_keys.includes('auth:e2e-tests'), 'downstream scope must be blocked while upstream is active');

    const readyBeforeMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_ready', arguments: { project: 'web' } },
      { protocolVersion: '2026-07-28', agent: 'gemini' },
    );
    assert.ok(!readyBeforeMcp.json.result.structuredContent.ready_keys.includes('auth:e2e-tests'));

    // Release upstream as `done` -> downstream becomes READY immediately (and sorts first by urgent priority!)
    const rel = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_release', arguments: { scope_key: 'auth:core', status: 'done', notes: 'Auth core complete' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(rel.json.result.structuredContent.ok, true);

    const readyAfterRest = await (await fetch(`${ctx.url}/api/claims/ready?project=web`, { headers: ctx.bearer })).json();
    assert.ok(readyAfterRest.ready_keys.includes('auth:e2e-tests'), 'downstream scope must unlock once upstream is done');
    assert.equal(readyAfterRest.ready_keys[0], 'auth:e2e-tests', 'urgent priority ready scope should sort ahead of medium');

    const readyAfterMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_ready', arguments: { project: 'web' } },
      { protocolVersion: '2026-07-28', agent: 'gemini' },
    );
    assert.ok(readyAfterMcp.json.result.structuredContent.ready_keys.includes('auth:e2e-tests'));
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Secret-Redacted Standalone HTML Replay Export (SHA-256 CSP, zero unsafe-inline)
// ---------------------------------------------------------------------------

test('v2 HTML Replay Export: redacts embedded secrets and emits standalone HTML with exact SHA-256 CSP (zero unsafe-inline)', async () => {
  const ctx = await startTestHub();
  try {
    // Construct synthetic test tokens dynamically so repo secret-scanners never see a literal prefix
    const fakeAnthropic = `${'sk'}-${'ant'}-api03-dummysecretvalue1234567890abcdef`;
    const fakeGithub = `${'ghp'}_dummysecretvalue1234567890abcdef123456`;

    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        channel: 'work',
        sender: 'claude',
        subject: `Rotate ${fakeAnthropic}`,
        body: `Found leaked keys ${fakeAnthropic} and ${fakeGithub} in old fixture; keeping safe text SAFE_MARKER_V2.`,
      }),
    });

    const res = await fetch(`${ctx.url}/api/export?format=replay&channel=work`, { headers: ctx.bearer });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);

    const cspHeader = res.headers.get('content-security-policy') || '';
    assert.ok(!cspHeader.includes('unsafe-inline'), `replay CSP must not contain unsafe-inline: ${cspHeader}`);
    assert.ok(!cspHeader.includes('unsafe-eval'), `replay CSP must not contain unsafe-eval: ${cspHeader}`);
    assert.match(cspHeader, /style-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(cspHeader, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(cspHeader, /connect-src 'none'/);

    const html = await res.text();
    assert.match(html, /^<!doctype html>/i);
    assert.ok(html.includes('SAFE_MARKER_V2'), 'ordinary message body must be preserved');
    assert.ok(!html.includes(fakeAnthropic), 'Anthropic-shaped secret must be redacted from HTML replay');
    assert.ok(!html.includes(fakeGithub), 'GitHub-shaped secret must be redacted from HTML replay');
    assert.match(html, /\[redacted /);
    assert.ok(!/<script[^>]+src=/i.test(html), 'replay HTML must be standalone with no external script src');
    assert.ok(!/<link[^>]+rel="stylesheet"/i.test(html), 'replay HTML must be standalone with no external stylesheet');

    // Verify SHA-256 CSP hashes match the exact inline <style> and executable <script> blocks byte-for-byte
    const styleBodies = extractExactTagBodies(html, 'style');
    const scriptBodies = extractExactTagBodies(html, 'script');
    assert.equal(styleBodies.length, 1, 'expected inline style block');
    assert.equal(scriptBodies.length, 1, 'expected exactly one executable inline script block');
    const expectedStyleHash = crypto.createHash('sha256').update(styleBodies[0], 'utf8').digest('base64');
    const expectedScriptHash = crypto.createHash('sha256').update(scriptBodies[0], 'utf8').digest('base64');
    assert.ok(cspHeader.includes(`'sha256-${expectedStyleHash}'`), 'CSP style-src hash must match <style> body');
    assert.ok(cspHeader.includes(`'sha256-${expectedScriptHash}'`), 'CSP script-src hash must match <script> body');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 6. MCP Trace Ring Buffer (stdio / http / a2a) + Clear
// ---------------------------------------------------------------------------

test('v2 MCP Trace Ring Buffer: records stdio, http, and a2a calls with latency/status and clears on DELETE', async () => {
  const ctx = await startTestHub();
  try {
    // 6a. HTTP MCP trace
    await ctx.mcpRpc('ping', {}, { protocolVersion: '2026-07-28', agent: 'claude' });

    // 6b. A2A trace
    await fetch(`${ctx.url}/a2a/v1?agent=gemini`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { channel: 'general' } }),
    });

    // 6c. Stdio proxy trace (sends X-Hub-Transport: stdio)
    const stdioOut = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--no-warnings', STDIO_PATH, '--agent', 'codex', '--url', ctx.url, '--data-dir', ctx.dataDir],
        { env: { ...process.env, AGENT_HUB_TOKEN: ctx.token }, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', () => resolve(out));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: {} })}\n`);
      child.stdin.end();
    });
    const stdioRes = JSON.parse(stdioOut.trim());
    assert.equal(stdioRes.id, 99);
    assert.equal(stdioRes.error, undefined, `unexpected stdio proxy error: ${JSON.stringify(stdioRes.error)}`);

    // 6d. Error trace
    await ctx.mcpRpc('tools/call', { name: 'no_such_tool', arguments: {} }, { protocolVersion: '2026-07-28', agent: 'claude' });

    // Verify GET /api/mcp/traces captures all 3 transports + latency + ok/error stats
    const allTraces = await (await fetch(`${ctx.url}/api/mcp/traces`, { headers: ctx.bearer })).json();
    assert.ok(allTraces.count >= 4);
    const transports = new Set(allTraces.traces.map((t) => t.transport));
    assert.ok(transports.has('http'), 'missing http trace');
    assert.ok(transports.has('a2a'), 'missing a2a trace');
    assert.ok(transports.has('stdio'), 'missing stdio trace');
    for (const tr of allTraces.traces) {
      assert.equal(typeof tr.latency_ms, 'number');
      assert.ok(tr.latency_ms >= 0);
      assert.equal(typeof tr.ok, 'boolean');
    }
    assert.ok(allTraces.stats.errors >= 1, 'error count should track failed tool call');

    const stdioOnly = await (await fetch(`${ctx.url}/api/mcp/traces?transport=stdio`, { headers: ctx.bearer })).json();
    assert.ok(stdioOnly.traces.length >= 1 && stdioOnly.traces.every((t) => t.transport === 'stdio'));

    // Scoped token cannot clear traces (403)
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'codex', label: 'trace-check' }),
      })
    ).json();
    assert.equal(
      (await fetch(`${ctx.url}/api/mcp/traces`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${minted.token}` },
      })).status,
      403,
    );

    // DELETE /api/mcp/traces clears buffer
    const delRes = await fetch(`${ctx.url}/api/mcp/traces`, { method: 'DELETE', headers: ctx.owner });
    assert.equal(delRes.status, 200);
    const cleared = await delRes.json();
    assert.equal(cleared.ok, true);
    assert.equal(cleared.count, 0);
    assert.equal(cleared.stats.total, 0);

    const afterClear = await (await fetch(`${ctx.url}/api/mcp/traces`, { headers: ctx.bearer })).json();
    assert.equal(afterClear.count, 0);
    assert.deepEqual(afterClear.traces, []);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 7. Sandboxed Open-File (POST /api/open-file)
// ---------------------------------------------------------------------------

test('v2 Sandboxed Open-File: rejects path traversal, external files, symlinks outside root, and scoped tokens', async () => {
  const ctx = await startTestHub();
  const sandboxTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-openfile-'));
  const outsideFile = path.join(sandboxTmp, 'secret-outside.txt');
  const wsDir = path.join(sandboxTmp, 'workspace');
  const insideFile = path.join(wsDir, 'allowed.mjs');
  const escapeLink = path.join(wsDir, 'escape-link.txt');

  try {
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(outsideFile, 'do not open\n', 'utf8');
    fs.writeFileSync(insideFile, 'export const ok = true;\n', 'utf8');

    // Register wsDir as a workspace root
    const wsRes = await fetch(`${ctx.url}/api/workspaces`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ name: 'SandboxWS', cwd: wsDir }),
    });
    assert.equal(wsRes.status, 201);
    const wsId = (await wsRes.json()).workspace.id;

    // Unauthenticated -> 401
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, dry_run: true }),
      })).status,
      401,
    );

    // Scoped participant token -> 403
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'open-file-deny' }),
      })
    ).json();
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, dry_run: true }),
      })).status,
      403,
    );

    // Empty / null-byte path -> 400
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: '' }),
      })).status,
      400,
    );
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'allowed.mjs\0.txt', workspace_id: wsId }),
      })).status,
      400,
    );

    // Relative path traversal outside workspace root -> 403
    const trav1 = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: '../secret-outside.txt', workspace_id: wsId, dry_run: true }),
    });
    assert.equal(trav1.status, 403);

    const trav2 = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: '../../../../../../etc/passwd', workspace_id: wsId, dry_run: true }),
    });
    assert.equal(trav2.status, 403);

    // Absolute path outside workspace root -> 403
    const absOut = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: outsideFile, workspace_id: wsId, dry_run: true }),
    });
    assert.equal(absOut.status, 403);

    // Symlink escaping workspace root -> 403 (if OS allows file symlinks without elevation)
    try {
      fs.symlinkSync(outsideFile, escapeLink, 'file');
      const symRes = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'escape-link.txt', workspace_id: wsId, dry_run: true }),
      });
      assert.equal(symRes.status, 403);
    } catch {
      /* Windows without Developer Mode may refuse file symlinks */
    }

    // Unsupported editor -> 400
    const badEd = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'evil-shell', dry_run: true }),
    });
    assert.equal(badEd.status, 400);

    // Legitimate file inside registered workspace root (dry_run) -> 200
    const okRes = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, line: 1, dry_run: true }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.dry_run, true);
    assert.equal(okData.line, 1);
    assert.ok(Array.isArray(okData.available_editors));
  } finally {
    await ctx.cleanup();
    fs.rmSync(sandboxTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 8. CLI v2.2, Setup Wizard (34 apps + TOML idempotency + .bak + --uninstall),
//    init-rules, install-git-guard, Zero ExperimentalWarning & resolveDefaultDataDir
// ---------------------------------------------------------------------------

test('v2 CLI & Packaging: zero ExperimentalWarning without --no-warnings, resolveDefaultDataDir fallback, setup (34 apps + TOML + .bak + uninstall), init-rules & install-git-guard', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-cli-v2-'));
  const fakeHome = path.join(scratch, 'home');
  const fakeAppData = path.join(fakeHome, 'AppData', 'Roaming');
  const fakeProj = path.join(scratch, 'project');
  const nonGitDir = path.join(scratch, 'outside-git');
  const gitLikeDir = path.join(scratch, 'with-git');
  const dataLikeDir = path.join(scratch, 'with-data');

  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakeAppData, { recursive: true });
  fs.mkdirSync(fakeProj, { recursive: true });
  fs.mkdirSync(nonGitDir, { recursive: true });
  fs.mkdirSync(path.join(gitLikeDir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(dataLikeDir, 'data'), { recursive: true });

  try {
    // 8a. Zero ExperimentalWarning on `node cli.mjs --version` WITHOUT --no-warnings
    const verRun = await execFileAsync(process.execPath, [CLI_PATH, '--version'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    assert.equal(verRun.stdout.trim(), `agent-hub v${VERSION}`);
    assert.ok(!verRun.stderr.includes('ExperimentalWarning'), `Unexpected stderr warning: ${verRun.stderr}`);
    assert.equal(verRun.stderr.trim(), '', `Expected clean stderr, got: ${verRun.stderr}`);

    // 8b. resolveDefaultDataDir() fallback outside git repo vs inside repo/data dir
    assert.equal(resolveDefaultDataDir(nonGitDir), path.join(os.homedir(), '.agent-hub'));
    assert.equal(resolveDefaultDataDir(gitLikeDir), path.join(gitLikeDir, 'data'));
    assert.equal(resolveDefaultDataDir(dataLikeDir), path.join(dataLikeDir, 'data'));

    // Blank AGENT_HUB_PORT falls back cleanly to 18790 instead of 0
    const prevPort = process.env.AGENT_HUB_PORT;
    try {
      process.env.AGENT_HUB_PORT = '   ';
      const blankCfg = loadConfig({ dataDir: nonGitDir });
      assert.equal(blankCfg.port, 18790);
    } finally {
      if (prevPort === undefined) delete process.env.AGENT_HUB_PORT;
      else process.env.AGENT_HUB_PORT = prevPort;
    }

    // 8c. CLI subprocess `setup --dry-run --all --json` in isolated temp home (all 34 apps, zero writes)
    const dryCli = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'setup', '--dry-run', '--all', '--json', '--dir', fakeProj],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          APPDATA: fakeAppData,
          NODE_OPTIONS: '',
        },
      },
    );
    assert.equal(dryCli.stderr.trim(), '', `setup --dry-run emitted stderr: ${dryCli.stderr}`);
    const dryReport = JSON.parse(dryCli.stdout);
    assert.equal(dryReport.ok, true);
    assert.equal(dryReport.dry_run, true);
    const dryClients = new Set(dryReport.results.map((r) => r.client));
    assert.equal(SUPPORTED_SETUP_CLIENTS.length, 36);
    for (const c of SUPPORTED_SETUP_CLIENTS) {
      if (c === 'chatgpt') continue; // manual HTTPS remote-mcp connector (no local config file)
      assert.ok(dryClients.has(c), `setup --dry-run missing client ${c}`);
    }
    // Confirm dry-run wrote zero config files
    assert.equal(fs.existsSync(path.join(fakeHome, '.claude.json')), false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.codex', 'config.toml')), false);

    // 8d. Real setupClients in isolated temp home: pre-seeded configs -> .bak backup, TOML idempotency, legacy Antigravity, --uninstall
    const codexTomlPath = path.join(fakeHome, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true });
    fs.writeFileSync(
      codexTomlPath,
      'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "node"\nargs = ["other.js"]\n',
      'utf8',
    );
    const legacyAgyPath = path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json');
    fs.mkdirSync(path.dirname(legacyAgyPath), { recursive: true });
    fs.writeFileSync(legacyAgyPath, JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2), 'utf8');

    const install1 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install1.ok, true);
    assert.equal(install1.results.length, 36, '35 apps + 1 detected legacy Antigravity path');
    const codexResult1 = install1.results.find((r) => r.client === 'codex');
    assert.equal(codexResult1.status, 'updated');
    assert.ok(codexResult1.backup && fs.existsSync(codexResult1.backup), 'Codex update must create .bak backup');
    assert.match(path.basename(codexResult1.backup), /^config\.toml\.bak-/);

    const legacyResult = install1.results.find((r) => r.path === legacyAgyPath);
    assert.equal(legacyResult.status, 'updated');
    assert.ok(legacyResult.backup && fs.existsSync(legacyResult.backup), 'legacy Antigravity update must create .bak backup');

    const codexAfter1 = fs.readFileSync(codexTomlPath, 'utf8');
    assert.match(codexAfter1, /model = "gpt-5"/);
    assert.match(codexAfter1, /\[mcp_servers\.other\]/);
    assert.match(codexAfter1, /\[mcp_servers\.agent-hub\]/);

    // Second run MUST be 100% idempotent (all unchanged, no duplicate TOML section)
    const install2 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install2.ok, true);
    assert.ok(install2.results.every((r) => r.status === 'unchanged'), 'second setup pass must be fully idempotent');
    const codexAfter2 = fs.readFileSync(codexTomlPath, 'utf8');
    assert.equal(codexAfter2, codexAfter1);
    assert.equal((codexAfter2.match(/\[mcp_servers\.agent-hub\]/g) || []).length, 1);

    // Direct upsertTomlSection / removeTomlSection unit verification
    const up1 = upsertTomlSection('a = 1\n', 'mcp_servers.agent-hub', ['command = "node"']);
    const up2 = upsertTomlSection(up1, 'mcp_servers.agent-hub', ['command = "node"']);
    assert.equal(up1, up2);
    const rem = removeTomlSection(up2, 'mcp_servers.agent-hub');
    assert.equal(rem.removed, true);
    assert.equal(rem.content, 'a = 1\n');

    // Uninstall removes agent-hub across all apps while preserving user entries
    const uninstallRes = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      uninstall: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(uninstallRes.ok, true);
    assert.ok(uninstallRes.results.every((r) => r.status === 'removed'));
    const codexAfterUninst = fs.readFileSync(codexTomlPath, 'utf8');
    assert.ok(!codexAfterUninst.includes('[mcp_servers.agent-hub]'));
    assert.ok(codexAfterUninst.includes('[mcp_servers.other]'), 'other Codex MCP servers must survive uninstall');
    const legacyAfterUninst = JSON.parse(fs.readFileSync(legacyAgyPath, 'utf8'));
    assert.equal(legacyAfterUninst.mcpServers['agent-hub'], undefined);
    assert.ok(legacyAfterUninst.mcpServers.existing, 'other Antigravity MCP servers must survive uninstall');

    // 8e. `cli.mjs init-rules` (create, idempotent unchanged, --force update, append to existing)
    const rulesCli = await execFileAsync(process.execPath, [CLI_PATH, 'init-rules', '--dir', fakeProj, '--json'], {
      encoding: 'utf8',
    });
    const rules1 = JSON.parse(rulesCli.stdout);
    assert.equal(rules1.status, 'created');
    const agentsMd = fs.readFileSync(path.join(fakeProj, 'AGENTS.md'), 'utf8');
    assert.match(agentsMd, /<!-- agent-hub:rules:start -->/);
    assert.match(agentsMd, /hub_session_start/);
    assert.match(agentsMd, /<!-- agent-hub:rules:end -->/);

    const rules2 = initRulesFile({ dir: fakeProj, file: 'AGENTS.md' });
    assert.equal(rules2.status, 'unchanged');

    const rules3 = initRulesFile({ dir: fakeProj, file: 'AGENTS.md', force: true });
    assert.equal(rules3.status, 'updated');

    fs.writeFileSync(path.join(fakeProj, 'GEMINI.md'), '# Existing User Rules\n', 'utf8');
    const rulesAppend = initRulesFile({ dir: fakeProj, file: 'GEMINI.md' });
    assert.equal(rulesAppend.status, 'appended');
    const geminiMd = fs.readFileSync(path.join(fakeProj, 'GEMINI.md'), 'utf8');
    assert.match(geminiMd, /# Existing User Rules/);
    assert.match(geminiMd, /<!-- agent-hub:rules:start -->/);

    // 8f. `cli.mjs install-git-guard` + offline/online `check-leases`
    execFileSync('git', ['init', fakeProj], { stdio: 'ignore' });
    const guardCli = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'install-git-guard', '--dir', fakeProj, '--json'],
      { encoding: 'utf8' },
    );
    const guardRes = JSON.parse(guardCli.stdout);
    assert.equal(guardRes.ok, true);
    assert.equal(guardRes.status, 'installed');
    const hookContent = fs.readFileSync(guardRes.path, 'utf8');
    assert.match(hookContent, /# agent-hub-git-guard/);
    assert.match(hookContent, /check-leases --staged --hook/);

    // Uninstall removes Agent Hub hook cleanly; atomic 'wx' write verifies removal (fails with EEXIST if still present)
    const unguard = installGitGuard({ dir: fakeProj, uninstall: true });
    assert.equal(unguard.status, 'removed');

    // Refuses to overwrite foreign hook without --force, backs up with --force
    fs.writeFileSync(guardRes.path, '#!/bin/sh\necho custom-hook\n', { encoding: 'utf8', flag: 'wx' });
    assert.throws(() => installGitGuard({ dir: fakeProj }), /Existing pre-commit hook/);
    const forcedGuard = installGitGuard({ dir: fakeProj, force: true });
    assert.equal(forcedGuard.status, 'installed');
    assert.ok(forcedGuard.backup && fs.existsSync(forcedGuard.backup));

    // Offline hook mode exits 0 gracefully
    const offlineCheck = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--hook', '--url', 'http://127.0.0.1:1', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(offlineCheck.stdout).offline, true);

    // 8g. Ecosystem manifests & 2.0.0 packaging sanity
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.equal(pkg.version, VERSION);
    assert.ok(pkg.mcpName, 'package.json must declare mcpName');
    const gemExt = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'gemini-extension.json'), 'utf8'));
    assert.equal(gemExt.version, VERSION);
    const srvJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'server.json'), 'utf8'));
    assert.equal(srvJson.version, VERSION);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'glama.json')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'smithery.yaml')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'GEMINI.md')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'commands', 'hub-sync.toml')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'commands', 'hub-handoff.toml')), true);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 9. Live CLI check-leases Blocking, MCP SSE Last-Event-ID Replay & A2A Proposal State
// ---------------------------------------------------------------------------

test('v2 Live CLI lease guard blocks collisions, MCP SSE replays via Last-Event-ID, and A2A tasks/get reflects proposal input_required', async () => {
  const ctx = await startTestHub();
  try {
    // 9a. Online CLI `check-leases` exits 1 when colliding with peer lease, 0 for owner
    await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({ scope_key: 'sec:auth', target: 'Auth lock', owner: 'claude', paths: ['src/auth/**'] }),
    });
    const cliEnv = {
      ...process.env,
      AGENT_HUB_URL: ctx.url,
      AGENT_HUB_TOKEN: ctx.token,
      AGENT_HUB_DATA_DIR: ctx.dataDir,
    };
    const clearRun = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--agent', 'claude', '--json'],
      { encoding: 'utf8', env: cliEnv },
    );
    assert.equal(JSON.parse(clearRun.stdout).ok, true);

    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--agent', 'codex', '--hook'],
          { encoding: 'utf8', env: cliEnv },
        ),
      (err) => err.code === 1 && /exclusively leased by @claude/i.test(err.stderr),
    );

    // 9b. MCP GET /mcp SSE Last-Event-ID replay
    const init = await ctx.mcpRpc('initialize', { protocolVersion: '2026-07-28' }, { agent: 'codex' });
    const sid = init.headers.get('mcp-session-id');
    await ctx.mcpRpc('resources/subscribe', { uri: 'hub://channels/work/messages' }, { sid, protocolVersion: '2026-07-28' });
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'claude', body: 'Missed while disconnected' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    const ac = new AbortController();
    const replayRes = await fetch(`${ctx.url}/mcp`, {
      headers: { Authorization: `Bearer ${ctx.token}`, 'Mcp-Session-Id': sid, 'Last-Event-ID': '0' },
      signal: AbortSignal.any([ac.signal, AbortSignal.timeout(4000)]),
    });
    const reader = replayRes.body.pipeThrough(new TextDecoderStream()).getReader();
    let replayText = '';
    while (!replayText.includes('hub://channels/work/messages')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      replayText += value;
    }
    ac.abort();
    assert.match(replayText, /"method":"notifications\/resources\/updated"/);

    // 9c. A2A tasks/get reflects TASK_STATE_INPUT_REQUIRED for pending proposals, TASK_STATE_COMPLETED after decision
    const prop = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_propose', arguments: { channel: 'work', from: 'claude', title: 'A2A gated change', body: 'Need sign-off' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    const propSeq = String(prop.json.result.structuredContent.message.seq);
    const pendingTask = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tasks/get', params: { id: propSeq } }),
      })
    ).json();
    assert.equal(pendingTask.result.status.state, 'TASK_STATE_INPUT_REQUIRED');

    await fetch(`${ctx.url}/api/messages/${propSeq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'approved', note: 'OK' }),
    });
    const doneTask = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tasks/get', params: { id: propSeq } }),
      })
    ).json();
    assert.equal(doneTask.result.status.state, 'TASK_STATE_COMPLETED');

    // 9d. CLI `propose --wait` parks via stateless MCP hub_propose and wakes in <1s on `decide`
    const cliPropPromise = execFileAsync(
      process.execPath,
      [CLI_PATH, 'propose', 'work', '--from', 'claude', '--subject', 'CLI Wait Gate', 'Ship v2 CLI wait', '--wait', '--timeout', '15', '--json'],
      { encoding: 'utf8', env: cliEnv },
    );
    let cliPending = null;
    for (let i = 0; i < 60; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      cliPending = att.proposals.find((p) => p.subject === 'CLI Wait Gate');
      if (cliPending) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(cliPending, 'CLI propose --wait must register pending proposal');
    const tDecide = Date.now();
    await execFileAsync(
      process.execPath,
      [CLI_PATH, 'decide', String(cliPending.seq), 'approved', '--note', 'Approved via CLI'],
      { encoding: 'utf8', env: cliEnv },
    );
    const cliPropOut = await cliPropPromise;
    assert.ok(Date.now() - tDecide < 1500, 'CLI propose --wait must wake quickly on decide');
    const cliPropJson = JSON.parse(cliPropOut.stdout);
    assert.equal(cliPropJson.decided, true);
    assert.equal(cliPropJson.decision, 'approved');
    assert.equal(cliPropJson.decision_note, 'Approved via CLI');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 10. Frontend v2.0 Modules Strict CSP, Escaping & Behavior
// ---------------------------------------------------------------------------

test('v2 Frontend modules: Swarm Radar, MCP Inspector, Attention Inbox, Scopes Kanban, Playbooks, 12 Connect tabs, Diff lines, Sound & Keys comply with strict CSP', () => {
  const radarHtml = renderSwarmGraph({
    publicConfig: { hubName: 'Agent Hub', defaultHuman: 'owner' },
    agents: [
      { id: 'claude', display_name: 'Claude', status: 'working', role: 'architect' },
      { id: 'codex', display_name: 'Codex <v2>', status: 'waiting', role: 'builder' },
    ],
    messages: [
      {
        seq: 5,
        channel: 'work',
        sender: 'claude',
        to: ['codex'],
        mentions: ['codex'],
        kind: 'handoff',
        body: '@codex review <script>x</script>',
        created_at: '2026-12-01T12:00:00Z',
      },
    ],
    claims: [{ scope_key: 'auth:core', owner: 'claude', status: 'active', paths: ['src/auth/**'] }],
  });
  assert.match(radarHtml, /class="radar-svg"/);
  assert.match(radarHtml, /data-radar-agent="claude"/);
  assert.match(radarHtml, /data-arc-from="claude"/);
  assert.equal(radarHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(radarHtml, /\sstyle=/i);
  assert.doesNotMatch(radarHtml, /\son[a-z]+=/i);

  const inspHtml = renderMcpInspector([
    { ts: '2026-12-01T12:00:00Z', agent: 'claude', transport: 'stdio', method: 'tools/call', tool: 'hub_post', latency_ms: 12, ok: true, payload_bytes: 512 },
    { ts: '2026-12-01T12:00:01Z', agent: 'gemini', transport: 'a2a', method: 'message/send', tool: 'hub_post', latency_ms: 420, ok: false, error: '<boom>', payload_bytes: 256 },
  ]);
  assert.match(inspHtml, /trace-transport-stdio/);
  assert.match(inspHtml, /trace-transport-a2a/);
  assert.match(inspHtml, /&lt;boom&gt;/);
  assert.doesNotMatch(inspHtml, /\sstyle=/i);

  const attHtml = renderAttentionStrip({
    count: 2,
    proposals: [{ seq: 9, channel: 'work', sender: 'claude', subject: 'Schema <plan>' }],
    blocked_claims: [{ scope_key: 'ui:x', owner: 'codex', target: 'Fix CSS' }],
  });
  assert.match(attHtml, /attention-proposal/);
  assert.match(attHtml, /Schema &lt;plan&gt;/);
  assert.doesNotMatch(attHtml, /\sstyle=/i);

  const kanbanHtml = renderScopesKanban(
    [
      { id: 1, scope_key: 'a:1', target: 'Upstream', owner: 'claude', status: 'done', paths: ['src/a/**'], depends_on: [], priority: 'high' },
      { id: 2, scope_key: 'a:2', target: 'Downstream', owner: 'codex', status: 'active', paths: ['src/b/**'], depends_on: ['a:1'], priority: 'urgent' },
      { id: 3, scope_key: 'a:3', target: 'Waiting', owner: 'gemini', status: 'blocked', paths: [], depends_on: ['a:2'], priority: 'medium' },
    ],
    new Set(['a:2']),
  );
  assert.match(kanbanHtml, /kanban-col-active/);
  assert.match(kanbanHtml, /kanban-col-blocked/);
  assert.match(kanbanHtml, /kanban-col-done/);
  assert.match(kanbanHtml, /kanban-col-released/);
  assert.match(kanbanHtml, /scope-ready-badge/);
  assert.doesNotMatch(kanbanHtml, /\sstyle=/i);

  assert.equal(PLAYBOOK_TEMPLATES.length, 4);
  const pbHtml = renderPlaybookCards();
  assert.match(pbHtml, /data-run-playbook=/);
  assert.doesNotMatch(pbHtml, /\sstyle=/i);

  // All 12 Connect Apps tabs render cleanly
  const tabs = ['claude', 'codex', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'vscode', 'opencode', 'claude-desktop', 'http', 'cli', 'agents-md'];
  const pubCfg = { rootDir: '/path/to/agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  for (const tab of tabs) {
    const snip = buildConnectSnippet(tab, 'claude', pubCfg);
    assert.ok(snip && typeof snip.code === 'string' && snip.code.length > 10, `connect tab ${tab} must produce snippet`);
  }

  // Diff line parser
  const parsed = parseDiffLines('--- a/src/auth.mjs\n+++ b/src/auth.mjs\n@@ -10,2 +10,3 @@\n const a = 1;\n+const b = 2;\n');
  assert.ok(parsed.some((l) => l.cls === 'add' && l.line === 11 && l.file === 'src/auth.mjs' && l.commentable === true));

  // Sound preference storage & safe no-op without AudioContext
  const memStore = new Map();
  const mockStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
  };
  assert.equal(isSoundEnabled(mockStorage), false);
  setSoundEnabled(true, mockStorage);
  assert.equal(isSoundEnabled(mockStorage), true);
  assert.equal(playCue('mention', { storage: mockStorage }), false, 'gracefully no-ops in Node without AudioContext');

  // Keyboard registry cross-OS parsing & editable suppression
  assert.equal(formatKeyCombo('mod+shift+i', false), 'Ctrl+Shift+I');
  assert.equal(formatKeyCombo('mod+shift+i', true), '⇧⌘I');
  assert.equal(parseKeyCombo('mod+k', false).ctrl, true);
  let fired = 0;
  const reg = createKeyRegistry([
    { combo: 'c', run: () => { fired += 1; } },
    { combo: 'mod+shift+i', allowInInput: true, run: () => { fired += 10; } },
  ], { isMac: false });
  assert.equal(reg.handleKeydown({ key: 'c', target: { tagName: 'INPUT' }, preventDefault() {} }), false);
  assert.equal(reg.handleKeydown({ key: 'c', target: { tagName: 'BODY' }, preventDefault() {} }), true);
  assert.equal(reg.handleKeydown({ key: 'I', ctrlKey: true, shiftKey: true, target: { tagName: 'INPUT' }, preventDefault() {} }), true);
  assert.equal(fired, 11);
});

// ---------------------------------------------------------------------------
// 11. v2.2 34-App Setup & Formatters (Vibe, Kilo JSONC, Zed, Amp, Goose YAML,
//     Continue YAML, Grok TOML), Qwen httpUrl, init-rules --all & cli.mjs mcp
// ---------------------------------------------------------------------------

test('v2.2 34-App Setup & Formatters: idempotent round-trip + .bak + sibling preservation + --uninstall, Qwen httpUrl, init-rules --all & cli.mjs mcp stdio', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v21-setup-'));
  const fakeHome = path.join(scratch, 'home');
  const fakeAppData = path.join(fakeHome, 'AppData', 'Roaming');
  const fakeProj = path.join(scratch, 'project');
  fs.mkdirSync(fakeAppData, { recursive: true });
  fs.mkdirSync(fakeProj, { recursive: true });

  const isWin = process.platform === 'win32';
  const vibePath = path.join(fakeHome, '.vibe', 'config.toml');
  const kiloPath = path.join(fakeHome, '.config', 'kilo', 'kilo.jsonc');
  const zedPath = isWin
    ? path.join(fakeAppData, 'Zed', 'settings.json')
    : path.join(fakeHome, '.config', 'zed', 'settings.json');
  const ampPath = isWin
    ? path.join(fakeAppData, 'amp', 'settings.json')
    : path.join(fakeHome, '.config', 'amp', 'settings.json');
  const goosePath = isWin
    ? path.join(fakeAppData, 'Block', 'goose', 'config', 'config.yaml')
    : path.join(fakeHome, '.config', 'goose', 'config.yaml');
  const continuePath = path.join(fakeHome, '.continue', 'mcpServers', 'agent-hub.yaml');
  const continueSiblingPath = path.join(fakeHome, '.continue', 'mcpServers', 'sibling.yaml');
  const grokPath = path.join(fakeHome, '.grok', 'config.toml');

  const seedFile = (p, content) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  };

  let hubCtx = null;
  try {
    // Pre-seed sibling configs for all 7 non-standard formatters
    seedFile(
      vibePath,
      'model = "devstral-small-latest"\n\n[[mcp_servers]]\nname = "sibling"\ntransport = "stdio"\ncommand = "echo"\nargs = ["hi"]\n',
    );
    seedFile(
      kiloPath,
      '{\n  // Kilo JSONC line comment\n  /* block comment */\n  "mcp": {\n    "existing": {\n      "type": "local",\n      "command": ["echo", "kilo"],\n    },\n  },\n}\n',
    );
    seedFile(
      zedPath,
      '{\n  // Zed JSONC comment\n  "theme": "One Dark",\n  "context_servers": {\n    "existing": {\n      "command": "echo",\n      "args": [],\n      "env": {},\n    },\n  },\n}\n',
    );
    seedFile(
      ampPath,
      JSON.stringify(
        {
          'amp.theme': 'dark',
          'amp.mcpServers': {
            existing: { command: 'npx', args: ['-y', 'sibling'] },
          },
        },
        null,
        2,
      ) + '\n',
    );
    seedFile(
      goosePath,
      'GOOSE_PROVIDER: openai\nextensions:\n  developer:\n    name: developer\n    type: builtin\n    enabled: true\n',
    );
    seedFile(continuePath, 'name: Old Hub\nversion: 0.0.1\nschema: v1\nmcpServers: []\n');
    seedFile(continueSiblingPath, 'name: Sibling Server\nschema: v1\nmcpServers: []\n');
    seedFile(
      grokPath,
      'model = "grok-4.7"\n\n[mcp_servers.existing]\ncommand = "node"\nargs = ["existing.js"]\n',
    );

    // 11a. listSetupClients detects all 34 catalog entries across 3 groups
    const listing = listSetupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      detectCli: false,
    });
    assert.equal(listing.total, 36);
    assert.deepEqual(
      listing.groups.map((g) => g.id),
      ['core', 'chinese', 'global'],
    );
    assert.equal(listing.detected, 7);

    // 11b. First install pass: updates all 7 with .bak-* backups and preserves siblings
    const targetsCsv = 'vibe,kilo-code,zed,amp,goose,continue,grok';
    const install1 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: targetsCsv,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install1.ok, true);
    assert.equal(install1.results.length, 7);
    for (const r of install1.results) {
      assert.equal(r.status, 'updated', `expected updated for ${r.client}, got ${r.status}`);
      assert.ok(r.backup && fs.existsSync(r.backup), `expected .bak backup for ${r.client}`);
      assert.match(path.basename(r.backup), /\.bak-/);
    }

    // Verify exact format output + sibling preservation
    const vibeAfter1 = fs.readFileSync(vibePath, 'utf8');
    assert.match(vibeAfter1, /model = "devstral-small-latest"/);
    assert.match(vibeAfter1, /name = "sibling"/);
    assert.match(vibeAfter1, /\[\[mcp_servers\]\]/);
    assert.match(vibeAfter1, /name = "agent-hub"/);

    const kiloAfter1 = JSON.parse(fs.readFileSync(kiloPath, 'utf8'));
    assert.ok(kiloAfter1.mcp.existing, 'Kilo sibling must survive');
    assert.equal(kiloAfter1.mcp['agent-hub'].type, 'local');
    assert.ok(Array.isArray(kiloAfter1.mcp['agent-hub'].command));

    const zedAfter1 = JSON.parse(fs.readFileSync(zedPath, 'utf8'));
    assert.equal(zedAfter1.theme, 'One Dark');
    assert.ok(zedAfter1.context_servers.existing, 'Zed sibling must survive');
    assert.ok(zedAfter1.context_servers['agent-hub'].command);
    assert.ok(Array.isArray(zedAfter1.context_servers['agent-hub'].args));

    const ampAfter1 = JSON.parse(fs.readFileSync(ampPath, 'utf8'));
    assert.equal(ampAfter1['amp.theme'], 'dark');
    assert.ok(ampAfter1['amp.mcpServers'].existing, 'Amp sibling must survive');
    assert.ok(ampAfter1['amp.mcpServers']['agent-hub'].command);

    const gooseAfter1 = fs.readFileSync(goosePath, 'utf8');
    assert.match(gooseAfter1, /GOOSE_PROVIDER: openai/);
    assert.match(gooseAfter1, /extensions:/);
    assert.match(gooseAfter1, /^\s+developer:/m);
    assert.match(gooseAfter1, /^\s+agent-hub:/m);
    assert.match(gooseAfter1, /type: stdio/);

    const continueAfter1 = fs.readFileSync(continuePath, 'utf8');
    assert.match(continueAfter1, /schema: v1/);
    assert.match(continueAfter1, /- name: agent-hub/);
    assert.equal(
      fs.readFileSync(continueSiblingPath, 'utf8'),
      'name: Sibling Server\nschema: v1\nmcpServers: []\n',
    );

    const grokAfter1 = fs.readFileSync(grokPath, 'utf8');
    assert.match(grokAfter1, /model = "grok-4\.7"/);
    assert.match(grokAfter1, /\[mcp_servers\.existing\]/);
    assert.match(grokAfter1, /\[mcp_servers\.agent-hub\]/);

    // 11c. Second install pass must be 100% idempotent
    const install2 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: targetsCsv,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install2.ok, true);
    assert.ok(
      install2.results.every((r) => r.status === 'unchanged'),
      `second pass must be unchanged: ${JSON.stringify(install2.results.map((r) => [r.client, r.status]))}`,
    );
    assert.equal((fs.readFileSync(vibePath, 'utf8').match(/name = "agent-hub"/g) || []).length, 1);
    assert.equal((fs.readFileSync(grokPath, 'utf8').match(/\[mcp_servers\.agent-hub\]/g) || []).length, 1);

    // 11d. Clean --uninstall removes agent-hub while preserving every sibling
    const uninst = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: targetsCsv,
      uninstall: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(uninst.ok, true);
    assert.ok(uninst.results.every((r) => r.status === 'removed'));

    const vibeAfterUninst = fs.readFileSync(vibePath, 'utf8');
    assert.ok(!vibeAfterUninst.includes('name = "agent-hub"'));
    assert.ok(vibeAfterUninst.includes('name = "sibling"'));
    assert.ok(vibeAfterUninst.includes('model = "devstral-small-latest"'));

    const kiloAfterUninst = JSON.parse(fs.readFileSync(kiloPath, 'utf8'));
    assert.equal(kiloAfterUninst.mcp['agent-hub'], undefined);
    assert.ok(kiloAfterUninst.mcp.existing);

    const zedAfterUninst = JSON.parse(fs.readFileSync(zedPath, 'utf8'));
    assert.equal(zedAfterUninst.context_servers['agent-hub'], undefined);
    assert.ok(zedAfterUninst.context_servers.existing);
    assert.equal(zedAfterUninst.theme, 'One Dark');

    const ampAfterUninst = JSON.parse(fs.readFileSync(ampPath, 'utf8'));
    assert.equal(ampAfterUninst['amp.mcpServers']['agent-hub'], undefined);
    assert.ok(ampAfterUninst['amp.mcpServers'].existing);
    assert.equal(ampAfterUninst['amp.theme'], 'dark');

    const gooseAfterUninst = fs.readFileSync(goosePath, 'utf8');
    assert.ok(!gooseAfterUninst.includes('agent-hub:'));
    assert.match(gooseAfterUninst, /GOOSE_PROVIDER: openai/);
    assert.match(gooseAfterUninst, /extensions:/);
    assert.match(gooseAfterUninst, /^\s+developer:/m);

    assert.equal(fs.existsSync(continuePath), false, 'Continue agent-hub.yaml must be unlinked on uninstall');
    assert.equal(fs.existsSync(continueSiblingPath), true, 'Continue sibling.yaml must survive uninstall');

    const grokAfterUninst = fs.readFileSync(grokPath, 'utf8');
    assert.ok(!grokAfterUninst.includes('[mcp_servers.agent-hub]'));
    assert.ok(grokAfterUninst.includes('[mcp_servers.existing]'));
    assert.ok(grokAfterUninst.includes('model = "grok-4.7"'));

    // 11e. Qwen HTTP config explicitly emits "httpUrl" (NOT "url")
    const qwenHttp = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'mcp-config', '--client', 'qwen', '--transport', 'http'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    assert.equal(qwenHttp.stderr.trim(), '');
    const jsonStart = qwenHttp.stdout.indexOf('{');
    assert.ok(jsonStart >= 0, 'qwen mcp-config must output JSON snippet');
    const qwenCfg = JSON.parse(qwenHttp.stdout.slice(jsonStart));
    assert.match(qwenCfg.mcpServers['agent-hub'].httpUrl, /\/mcp\?agent=qwen$/);
    assert.equal(qwenCfg.mcpServers['agent-hub'].url, undefined);

    // 11f. `init-rules --all` creates all 5 files including QWEN.md & CODEBUDDY.md
    assert.equal(SUPPORTED_RULES_FILES.length, 5);
    const rulesAllRun = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'init-rules', '--all', '--dir', fakeProj, '--json'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    assert.equal(rulesAllRun.stderr.trim(), '');
    const rulesAllJson = JSON.parse(rulesAllRun.stdout);
    assert.equal(rulesAllJson.ok, true);
    assert.equal(rulesAllJson.results.length, 5);
    const createdNames = rulesAllJson.results.map((r) => path.basename(r.path)).sort();
    assert.deepEqual(createdNames, ['AGENTS.md', 'CLAUDE.md', 'CODEBUDDY.md', 'GEMINI.md', 'QWEN.md']);
    for (const r of rulesAllJson.results) {
      assert.equal(r.status, 'created');
      const txt = fs.readFileSync(r.path, 'utf8');
      assert.match(txt, /<!-- agent-hub:rules:start -->/);
      assert.match(txt, /hub_session_start/);
    }
    const rulesAllRun2 = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'init-rules', '--all', '--dir', fakeProj, '--json'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    assert.ok(JSON.parse(rulesAllRun2.stdout).results.every((r) => r.status === 'unchanged'));

    // 11g. `node cli.mjs mcp` stdio JSON-RPC `initialize` + `ping` + `tools/list` with empty stderr
    hubCtx = await startTestHub();
    const mcpChild = spawn(
      process.execPath,
      [CLI_PATH, 'mcp', '--agent', 'stdio-v21', '--url', hubCtx.url, '--token', hubCtx.token, '--data-dir', hubCtx.dataDir],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, NODE_OPTIONS: '' },
      },
    );
    let mcpStderr = '';
    mcpChild.stderr.on('data', (chunk) => {
      mcpStderr += chunk.toString('utf8');
    });
    const responses = new Map();
    const waiters = new Map();
    let stdoutBuf = '';
    mcpChild.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined) {
          responses.set(msg.id, msg);
          const resolve = waiters.get(msg.id);
          if (resolve) {
            waiters.delete(msg.id);
            resolve(msg);
          }
        }
      }
    });
    const waitResp = (id) =>
      responses.has(id)
        ? Promise.resolve(responses.get(id))
        : new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error(`Timed out waiting for MCP stdio response id=${id}`)), 8000);
            waiters.set(id, (m) => {
              clearTimeout(t);
              resolve(m);
            });
          });
    try {
      mcpChild.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'v21-verifier', version: '1.0' } },
        })}\n`,
      );
      const initMsg = await waitResp(1);
      assert.equal(initMsg.error, undefined);
      assert.equal(initMsg.result.serverInfo.version, VERSION);

      mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: {} })}\n`);
      mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })}\n`);
      const [pingMsg, toolsMsg] = await Promise.all([waitResp(2), waitResp(3)]);
      assert.equal(pingMsg.error, undefined);
      assert.deepEqual(pingMsg.result, {});
      assert.equal(toolsMsg.error, undefined);
      assert.equal(toolsMsg.result.tools.length, 45);
      assert.ok(toolsMsg.result.tools.some((t) => t.name === 'hub_post'));
      assert.ok(toolsMsg.result.tools.some((t) => t.name === 'hub_session_start'));
      assert.ok(toolsMsg.result.tools.some((t) => t.name === 'hub_secret_list'));
      assert.ok(toolsMsg.result.tools.some((t) => t.name === 'hub_secret_get'));

      const exitCode = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Timed out waiting for cli.mjs mcp exit')), 5000);
        mcpChild.once('exit', (code) => {
          clearTimeout(t);
          resolve(code);
        });
        mcpChild.stdin.end();
      });
      assert.equal(exitCode, 0);
      assert.equal(mcpStderr, '', `cli.mjs mcp must emit empty stderr, got: ${mcpStderr}`);
    } finally {
      if (mcpChild.exitCode === null) mcpChild.kill();
    }
  } finally {
    if (hubCtx) await hubCtx.cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 12. v2.1 Autonomous In-Process MCP Tool Calling (OpenAICompatSession)
// ---------------------------------------------------------------------------

test('v2.1 OpenAICompatSession: streamed SSE delta.tool_calls -> real hub_post in SQLite & mcpTraces, hub_wait excluded, HTTP 400 chat-only fallback', async () => {
  // 12a. Verify hub_wait and hub_decide are strictly excluded from curated tools
  assert.equal(CURATED_HUB_TOOL_NAMES.includes('hub_wait'), false);
  assert.equal(CURATED_HUB_TOOL_NAMES.includes('hub_decide'), false);
  const openAiTools = buildOpenAiTools(MCP_TOOLS);
  const exposedNames = new Set(openAiTools.map((t) => t.function.name));
  assert.ok(exposedNames.has('hub_post'));
  assert.ok(exposedNames.has('hub_read'));
  assert.ok(exposedNames.has('hub_claim'));
  assert.equal(exposedNames.has('hub_wait'), false, 'hub_wait must never be exposed to OpenAI-compat models');
  assert.equal(exposedNames.has('hub_decide'), false, 'hub_decide must never be exposed to OpenAI-compat models');

  // 12b. Spin up mock local OpenAI HTTP server on ephemeral port 0
  const toolRequests = [];
  const chatOnlyRequests = [];
  const postedBody = 'Autonomous in-process MCP post from v2.1 verifier';

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');

    if (req.url === '/tools/v1/chat/completions') {
      toolRequests.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      const hasToolMsg = Array.isArray(body.messages) && body.messages.some((m) => m.role === 'tool');
      if (!hasToolMsg) {
        // Stream chunked delta.tool_calls invoking real hub_post
        const argStr = JSON.stringify({ channel: 'general', body: postedBody });
        const mid = Math.floor(argStr.length / 2);
        const frames = [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [{ index: 0, id: 'call_hub_post_1', type: 'function', function: { name: 'hub_post', arguments: '' } }],
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: argStr.slice(0, mid) } }] },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: argStr.slice(mid) } }] },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 },
          },
        ];
        for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      // Second round after tool execution: stream final assistant confirmation
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'Posted update to #general via in-process hub_post.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 },
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
      return;
    }

    if (req.url === '/chat-only/v1/chat/completions') {
      chatOnlyRequests.push(body);
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        res.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(
          JSON.stringify({
            error: { message: 'tools is not supported for this model', type: 'invalid_request_error' },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'Chat-only fallback reply OK.' }, finish_reason: 'stop' }],
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
      return;
    }

    res.writeHead(404, { Connection: 'close' });
    res.end('not found');
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}`;
  const ctx = await startTestHub({ runnersEnabled: true });

  try {
    // Create managed OpenAI-compatible agent with hubTools enabled
    const createRes = await fetch(`${ctx.url}/api/runner/agents`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        id: 'grok-v21',
        provider: 'openai-compat',
        baseUrl: `${mockUrl}/tools/v1`,
        model: 'grok-4.7',
        hubTools: true,
        channels: ['work'],
        trigger: 'mention',
      }),
    });
    assert.equal(createRes.status, 201);

    // Trigger managed agent via human message mentioning @grok-v21
    const triggerRes = await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        channel: 'work',
        sender: 'human',
        body: '@grok-v21 please post a status note to #general using hub_post.',
      }),
    });
    assert.equal(triggerRes.status, 201);

    // Wait for run to complete
    let completedRun = null;
    for (let i = 0; i < 160; i++) {
      const runsRes = await (await fetch(`${ctx.url}/api/runner/runs?agent=grok-v21`, { headers: ctx.bearer })).json();
      const latest = (runsRes.runs || [])[0];
      if (latest && latest.status !== 'running' && latest.status !== 'not_started') {
        completedRun = latest;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(completedRun, 'managed openai-compat run must complete');
    assert.equal(completedRun.status, 'done', `expected done run, got ${completedRun.status}: ${completedRun.error}`);

    // Verify round-trip requests to mock OpenAI server
    assert.equal(toolRequests.length, 2, 'expected initial tool-call round + final summary round');
    const req1ToolNames = new Set((toolRequests[0].tools || []).map((t) => t.function?.name));
    assert.ok(req1ToolNames.has('hub_post'));
    assert.equal(req1ToolNames.has('hub_wait'), false, 'hub_wait must be excluded from wire tools payload');
    assert.equal(req1ToolNames.has('hub_decide'), false);
    const toolResultMsg = toolRequests[1].messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_hub_post_1');
    assert.ok(toolResultMsg, 'round 2 must include tool execution result');
    const toolResultJson = JSON.parse(toolResultMsg.content);
    assert.ok(toolResultJson.message?.seq > 0);

    // Verify hub_post message actually landed in SQLite under @grok-v21
    const generalMsgs = await (await fetch(`${ctx.url}/api/messages?channel=general&limit=20`, { headers: ctx.bearer })).json();
    const landed = generalMsgs.messages.find((m) => m.body === postedBody);
    assert.ok(landed, 'in-process hub_post message must be persisted in SQLite');
    assert.equal(landed.sender, 'grok-v21');

    // Verify in-process call recorded in mcpTraces
    const tracesRes = await (await fetch(`${ctx.url}/api/mcp/traces?agent=grok-v21`, { headers: ctx.bearer })).json();
    const traceHit = (tracesRes.traces || []).find(
      (t) => t.agent === 'grok-v21' && t.method === 'tools/call' && t.tool === 'hub_post' && t.ok === true,
    );
    assert.ok(traceHit, 'in-process hub_post must be recorded in mcpTraces');
    assert.equal(traceHit.protocol_version, 'in-process');

    // 12c. HTTP 400 chat-only graceful fallback
    const fallbackSess = new OpenAICompatSession({
      config: { model: 'chat-only-model', baseUrl: `${mockUrl}/chat-only/v1` },
      tools: openAiTools,
      toolExecutor: async () => ({ ok: true }),
    });
    const logs = [];
    fallbackSess.on('log', (entry) => logs.push(entry));
    const end1 = await new Promise((resolve) => {
      fallbackSess.once('turn_end', resolve);
      fallbackSess.sendTurn('Hello chat-only model');
    });
    assert.equal(end1.ok, true);
    assert.equal(end1.resultText, 'Chat-only fallback reply OK.');
    assert.equal(chatOnlyRequests.length, 2, 'round 0 fails 400 with tools, retries once without tools');
    assert.ok(Array.isArray(chatOnlyRequests[0].tools) && chatOnlyRequests[0].tools.length > 0);
    assert.equal(chatOnlyRequests[1].tools, undefined);
    assert.equal(fallbackSess.toolsUnsupported, true);
    assert.ok(
      logs.some((l) => /does not support function calling; continuing in chat-only mode/i.test(l.text)),
      'fallback must emit concise chat-only log note',
    );

    // Subsequent turn skips tools directly
    const end2 = await new Promise((resolve) => {
      fallbackSess.once('turn_end', resolve);
      fallbackSess.sendTurn('Second turn');
    });
    assert.equal(end2.ok, true);
    assert.equal(chatOnlyRequests.length, 3);
    assert.equal(chatOnlyRequests[2].tools, undefined);
  } finally {
    await ctx.cleanup();
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 13. v2.2 28 Model Presets + 10 ACP + 4 CLI Presets & GET /api/runner/presets
// ---------------------------------------------------------------------------

test('v2.2 Presets: 28 MODEL_PRESETS pass checkTerms() with valid groups, 10 ACP + 4 CLI presets, and GET /api/runner/presets', async () => {
  const validGroups = new Set(['frontier', 'china', 'router', 'local']);
  assert.equal(MODEL_PRESETS.length, 28);
  assert.equal(ACP_PRESETS.length, 10);
  assert.equal(CLI_PRESETS.length, 4);

  const seenIds = new Set();
  const seenGroups = new Set();
  for (const p of MODEL_PRESETS) {
    assert.ok(p.id && !seenIds.has(p.id), `duplicate or missing preset id: ${p.id}`);
    seenIds.add(p.id);
    assert.ok(validGroups.has(p.group), `invalid preset group "${p.group}" on ${p.id}`);
    seenGroups.add(p.group);
    assert.equal(typeof p.label, 'string');
    assert.equal(typeof p.baseUrl, 'string');
    assert.equal(typeof p.envKey, 'string');
    assert.ok(Array.isArray(p.models));

    const termsRes = checkTerms({
      provider: 'openai-compat',
      baseUrl: p.baseUrl,
      model: p.defaultModel || 'test-model',
    });
    assert.equal(termsRes.block, null, `preset ${p.id} (${p.baseUrl}) must pass checkTerms(), got: ${termsRes.block}`);
  }
  assert.deepEqual([...seenGroups].sort(), ['china', 'frontier', 'local', 'router']);

  // Confirm blocked Coding Plan endpoints & sk-sp- keys remain enforced
  assert.ok(
    checkTerms({
      provider: 'openai-compat',
      baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
      model: 'qwen3-coder-plus',
    }).block,
  );
  assert.ok(
    checkTerms(
      { provider: 'openai-compat', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen3-coder-plus' },
      { resolveKey: () => 'sk-sp-1234567890abcdef' },
    ).block,
  );

  // Verify live HTTP GET /api/runner/presets returns { presets, acpPresets, cliPresets }
  const ctx = await startTestHub({ runnersEnabled: true });
  try {
    const res = await fetch(`${ctx.url}/api/runner/presets`, { headers: ctx.bearer });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.presets.length, 28);
    assert.equal(body.acpPresets.length, 10);
    assert.equal(body.cliPresets.length, 4);
    for (const ap of body.acpPresets) {
      assert.equal(typeof ap.id, 'string');
      assert.equal(typeof ap.command, 'string');
      assert.equal(typeof ap.detected?.found, 'boolean');
    }
    for (const cp of body.cliPresets) {
      assert.equal(typeof cp.id, 'string');
      assert.equal(typeof cp.command, 'string');
      assert.equal(typeof cp.detected?.found, 'boolean');
    }
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 14. v2.2 Registry, Docker & Bilingual Manifests
// ---------------------------------------------------------------------------

test('v2.2 Registry & Docker Manifests: server.json, gemini-extension.json, Dockerfile & README.md Glama + zh-CN links', () => {
  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'server.json'), 'utf8'));
  assert.equal(serverJson.version, VERSION);
  assert.ok(
    typeof serverJson.description === 'string' && serverJson.description.length > 0 && serverJson.description.length <= 100,
    `server.json description must be <= 100 chars, got ${serverJson.description?.length}`,
  );
  assert.equal(serverJson.repository?.id, '1494385945');
  assert.equal(serverJson.packages?.[0]?.registryType, 'oci');
  assert.equal(serverJson.packages?.[0]?.identifier, `ghcr.io/mythikwolf/agent-hub:${VERSION}`);

  const geminiExt = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'gemini-extension.json'), 'utf8'));
  assert.equal(geminiExt.version, VERSION);
  assert.equal(geminiExt.mcpServers?.['agent-hub']?.cwd, '${extensionPath}');

  const dockerfile = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
  assert.ok(
    dockerfile.includes('LABEL io.modelcontextprotocol.server.name="io.github.mythikwolf/agent-hub"'),
    'Dockerfile must carry Official MCP Registry server name label',
  );
  assert.ok(dockerfile.includes('AGENT_HUB_DATA_DIR=/data'), 'Dockerfile must default AGENT_HUB_DATA_DIR to /data');

  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const readmeUrls = extractParsedUrls(readme);
  assert.ok(
    readmeUrls.some(
      (u) => u.protocol === 'https:' && u.hostname === 'glama.ai' && u.pathname === '/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg',
    ),
    'README.md must contain Glama MCP Score badge',
  );
  assert.ok(
    readmeUrls.some(
      (u) => u.protocol === 'https:' && u.hostname === 'glama.ai' && u.pathname === '/mcp/servers/ichikuruma22-star/agent-hub',
    ),
    'README.md must link to Glama server page',
  );
  assert.ok(readme.includes('./README.zh-CN.md'), 'README.md must link to ./README.zh-CN.md');
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'README.zh-CN.md')), true);

  // Regression: Docker volume mounts match Dockerfile AGENT_HUB_DATA_DIR=/data (never :/app/data)
  for (const rel of ['README.md', 'README.zh-CN.md', 'docs/replay-demo.js']) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.ok(content.includes('agent-hub-data:/data'), `${rel} must mount Docker volume at :/data`);
    assert.equal(content.includes(':/app/data'), false, `${rel} must not use stale :/app/data mount`);
  }

  // Regression: Connect Apps A2A v1.0 snippet targets POST /a2a/v1 (matching src/server.mjs)
  const a2aSnip = buildConnectSnippet('a2a', 'claude', {
    rootDir: '/path/to/agent-hub',
    baseUrl: 'http://127.0.0.1:18790',
  });
  assert.ok(a2aSnip.code.includes('http://127.0.0.1:18790/a2a/v1'), 'A2A snippet must target /a2a/v1');
  assert.doesNotMatch(a2aSnip.code, /\/a2a["'\s]/, 'A2A snippet must not point to bare /a2a');
});

// ---------------------------------------------------------------------------
// 15. v2.2.0 Attention Inbox Regression: POST /api/attention/read, zero-zombie
//     decideProposal(), workspace-scoped GET /api/attention & pending_acks sender filter
// ---------------------------------------------------------------------------

test('v2.2.0 Attention Inbox: POST /api/attention/read, zero-zombie decideProposal, workspace scoping & sender excluded from pending_acks', async () => {
  const ctx = await startTestHub();
  try {
    // Mint a scoped token for @claude to verify POST /api/attention/read identity boundary
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'v22-attention-scope' }),
      })
    ).json();
    const claudeScoped = { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' };

    // Create an isolated second workspace `alpha`
    const wsCreated = await (
      await fetch(`${ctx.url}/api/workspaces`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ id: 'alpha', name: 'Alpha Session' }),
      })
    ).json();
    const alphaChan = wsCreated.starter_channel.name;
    assert.equal(wsCreated.workspace.id, 'alpha');

    // 15a. Zero-zombie decideProposal(): proposal mentioning @human clears both proposals AND unread_mentions
    const propPost = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({
          channel: 'work',
          sender: 'claude',
          to: ['human'],
          kind: 'proposal',
          subject: 'Ship v2.2.0 Attention Inbox',
          body: '@human please approve v2.2.0 attention cursor fix',
        }),
      })
    ).json();
    const propSeq = propPost.message.seq;

    const attBeforeDecide = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.ok(attBeforeDecide.proposals.some((p) => p.seq === propSeq), 'pending proposal must appear in default workspace');
    assert.equal(
      attBeforeDecide.unread_mentions.some((m) => m.seq === propSeq),
      false,
      'pending proposal must not be double-counted in unread_mentions',
    );
    assert.ok(attBeforeDecide.cursor < propSeq, 'cursor starts behind newly posted proposal');

    const decRes = await fetch(`${ctx.url}/api/messages/${propSeq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'approved', note: 'LGTM' }),
    });
    assert.equal(decRes.status, 200);

    const attAfterDecide = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.equal(attAfterDecide.proposals.some((p) => p.seq === propSeq), false, 'decided proposal must clear');
    assert.equal(
      attAfterDecide.unread_mentions.some((m) => m.seq === propSeq),
      false,
      'decideProposal() must advance decider cursor so zero zombie unread_mentions remain',
    );
    assert.ok(attAfterDecide.cursor >= propSeq);

    // 15b. Sender excluded from pending_acks; recipient sees pending_acks & ack advances cursor cleanly
    const humanToCodex = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({
          channel: 'work',
          sender: 'human',
          to: ['codex'],
          body: '@codex please ack deploy notes',
          ack_required: true,
        }),
      })
    ).json();
    const claudeToHuman = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({
          channel: 'work',
          sender: 'claude',
          to: ['human'],
          body: '@human please ack audit summary',
          ack_required: true,
        }),
      })
    ).json();

    const attHuman = await (await fetch(`${ctx.url}/api/attention?workspace_id=default`, { headers: ctx.owner })).json();
    assert.equal(
      attHuman.pending_acks.some((m) => m.seq === humanToCodex.message.seq),
      false,
      'human must never be nagged for an ack_required message sent by human',
    );
    assert.ok(
      attHuman.pending_acks.some((m) => m.seq === claudeToHuman.message.seq),
      'human must see pending_ack for ack_required message addressed to human',
    );

    const attClaude = await (
      await fetch(`${ctx.url}/api/attention?agent=claude&workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.equal(
      attClaude.pending_acks.some((m) => m.seq === claudeToHuman.message.seq),
      false,
      'sender (claude) must be excluded from pending_acks',
    );
    const attCodex = await (
      await fetch(`${ctx.url}/api/attention?agent=codex&workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.ok(attCodex.pending_acks.some((m) => m.seq === humanToCodex.message.seq));

    // Acknowledging via reaction advances cursor and clears both pending_acks and unread_mentions
    const ackReact = await fetch(`${ctx.url}/api/messages/${claudeToHuman.message.seq}/reactions`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ agent: 'human', reaction: 'ack' }),
    });
    assert.equal(ackReact.status, 200);
    const attHumanPostAck = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.equal(attHumanPostAck.pending_acks.some((m) => m.seq === claudeToHuman.message.seq), false);
    assert.equal(attHumanPostAck.unread_mentions.some((m) => m.seq === claudeToHuman.message.seq), false);

    // 15c. Workspace-scoped GET /api/attention + POST /api/attention/read
    const alphaMention = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({
          channel: alphaChan,
          sender: 'codex',
          to: ['human'],
          body: '@human check alpha workspace mention',
        }),
      })
    ).json();
    const alphaProp = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({
          channel: alphaChan,
          sender: 'codex',
          to: ['human'],
          kind: 'proposal',
          subject: 'Alpha-only proposal',
          body: 'Only belongs in alpha workspace',
        }),
      })
    ).json();

    const attDefaultScoped = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=default`, { headers: ctx.owner })
    ).json();
    assert.equal(attDefaultScoped.workspace_id, 'default');
    assert.equal(attDefaultScoped.unread_mentions.some((m) => m.seq === alphaMention.message.seq), false);
    assert.equal(attDefaultScoped.proposals.some((p) => p.seq === alphaProp.message.seq), false);

    const attAlphaScoped = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=alpha`, { headers: ctx.owner })
    ).json();
    assert.equal(attAlphaScoped.workspace_id, 'alpha');
    assert.ok(attAlphaScoped.unread_mentions.some((m) => m.seq === alphaMention.message.seq));
    assert.ok(attAlphaScoped.proposals.some((p) => p.seq === alphaProp.message.seq));

    // POST /api/attention/read rejects invalid seq (400) and cross-agent scoped token (403)
    const badSeqRes = await fetch(`${ctx.url}/api/attention/read`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ seq: -5 }),
    });
    assert.equal(badSeqRes.status, 400);

    const crossAgentRes = await fetch(`${ctx.url}/api/attention/read`, {
      method: 'POST',
      headers: claudeScoped,
      body: JSON.stringify({ agent: 'human' }),
    });
    assert.equal(crossAgentRes.status, 403);

    // Owner POST /api/attention/read clears alpha unread_mentions cleanly
    const readRes = await fetch(`${ctx.url}/api/attention/read`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ workspace_id: 'alpha' }),
    });
    assert.equal(readRes.status, 200);
    const readJson = await readRes.json();
    assert.equal(readJson.ok, true);
    assert.equal(readJson.agent, 'human');
    assert.ok(readJson.cursor >= alphaProp.message.seq);
    assert.equal(readJson.unread_mentions.length, 0);

    const attAlphaAfterRead = await (
      await fetch(`${ctx.url}/api/attention?workspace_id=alpha`, { headers: ctx.owner })
    ).json();
    assert.equal(attAlphaAfterRead.unread_mentions.length, 0);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 16. v2.2.0 Windows Editor Resolution & Non-Crashing POST /api/open-file
// ---------------------------------------------------------------------------

test('v2.2.0 Open-File Editor Resolution: win32 3-parent lookup, POSIX shim exclusion, %dp0% JS shim & non-crashing spawn failure', async () => {
  const ctx = await startTestHub();
  const sandboxTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v22-openfile-'));
  const wsDir = path.join(sandboxTmp, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  const allowedFile = path.join(wsDir, 'allowed.mjs');
  fs.writeFileSync(allowedFile, 'export const v22 = true;\n', 'utf8');
  const metacharFile = path.join(wsDir, 'safe&meta.txt');
  fs.writeFileSync(metacharFile, 'metachar test\n', 'utf8');

  const prevPath = process.env.PATH;
  try {
    const wsRes = await (
      await fetch(`${ctx.url}/api/workspaces`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ name: 'OpenFile v22', cwd: wsDir }),
      })
    ).json();
    const wsId = wsRes.workspace.id;

    if (process.platform === 'win32') {
      // 16a. Extensionless POSIX bash shim MUST be excluded on win32
      const posixOnlyDir = path.join(sandboxTmp, 'posix-only');
      fs.mkdirSync(posixOnlyDir, { recursive: true });
      fs.writeFileSync(path.join(posixOnlyDir, 'cursor'), '#!/bin/sh\necho posix\n', 'utf8');
      process.env.PATH = posixOnlyDir;

      const dryPosix = await (
        await fetch(`${ctx.url}/api/open-file`, {
          method: 'POST',
          headers: ctx.owner,
          body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, dry_run: true }),
        })
      ).json();
      assert.equal(dryPosix.ok, true);
      assert.equal(dryPosix.editor, null, 'POSIX extensionless shim must never be selected on win32');
      assert.deepEqual(dryPosix.available_editors, []);

      // 16b. 3-parent lookup: <root>/Cursor.exe found from <root>/resources/app/bin/cursor.cmd
      // Dummy non-PE Cursor.exe guarantees spawn failure -> HTTP 500 JSON without crashing Node, and cursor.cmd is NOT run!
      const cursorRoot = path.join(sandboxTmp, 'cursor-install');
      const cursorBin = path.join(cursorRoot, 'resources', 'app', 'bin');
      const cmdMarker = path.join(sandboxTmp, 'cmd-should-not-run.txt');
      fs.mkdirSync(cursorBin, { recursive: true });
      fs.writeFileSync(path.join(cursorRoot, 'Cursor.exe'), 'NOT_A_VALID_WIN32_PE_BINARY', 'utf8');
      fs.writeFileSync(path.join(cursorBin, 'cursor.cmd'), `@echo off\r\necho RAN > "${cmdMarker}"\r\n`, 'utf8');
      process.env.PATH = cursorBin;

      const dry3Parent = await (
        await fetch(`${ctx.url}/api/open-file`, {
          method: 'POST',
          headers: ctx.owner,
          body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'cursor', dry_run: true }),
        })
      ).json();
      assert.equal(dry3Parent.ok, true);
      assert.equal(dry3Parent.editor, 'cursor');

      const failSpawn = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'cursor' }),
      });
      assert.equal(failSpawn.status, 500, 'invalid 3-parent Cursor.exe spawn must return HTTP 500 JSON');
      const failBody = await failSpawn.json();
      assert.equal(failBody.ok, false);
      assert.match(failBody.error, /Failed to launch cursor/i);
      assert.equal(fs.existsSync(cmdMarker), false, '3-parent Cursor.exe must be chosen ahead of cursor.cmd fallback');

      // Server process MUST stay completely healthy after spawn failure
      const health = await fetch(`${ctx.url}/health`);
      assert.equal(health.status, 200);

      // 16c. npm-style %dp0% JS shim resolution spawns via process.execPath directly (even without node on PATH)
      const jsShimDir = path.join(sandboxTmp, 'js-shim');
      const jsOut = path.join(sandboxTmp, 'fake-code-argv.json');
      fs.mkdirSync(jsShimDir, { recursive: true });
      fs.writeFileSync(
        path.join(jsShimDir, 'fake-code.mjs'),
        `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(jsOut)}, JSON.stringify(process.argv.slice(2)), 'utf8');\n`,
        'utf8',
      );
      fs.writeFileSync(
        path.join(jsShimDir, 'code.cmd'),
        '@echo off\r\nSET "dp0=%~dp0"\r\n"%_prog%" "%dp0%\\fake-code.mjs" %*\r\n',
        'utf8',
      );
      process.env.PATH = jsShimDir;

      const jsLaunch = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'code', line: 12 }),
      });
      assert.equal(jsLaunch.status, 200);
      for (let i = 0; i < 40 && !fs.existsSync(jsOut); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.existsSync(jsOut), true, '%dp0% JS shim target must run via process.execPath');
      const argvRecorded = JSON.parse(fs.readFileSync(jsOut, 'utf8'));
      assert.equal(argvRecorded[0], '--goto');
      assert.ok(argvRecorded[1].endsWith(':12'), `expected :12 goto target, got ${argvRecorded[1]}`);

      // 16d. .cmd fallback refuses shell metacharacters (&, |, etc.) in file path
      const cmdFallbackDir = path.join(sandboxTmp, 'cmd-fallback');
      fs.mkdirSync(cmdFallbackDir, { recursive: true });
      fs.writeFileSync(path.join(cmdFallbackDir, 'zed.cmd'), '@echo off\r\nexit /b 0\r\n', 'utf8');
      process.env.PATH = cmdFallbackDir;

      const metaRes = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'safe&meta.txt', workspace_id: wsId, editor: 'zed' }),
      });
      assert.equal(metaRes.status, 500);
      const metaJson = await metaRes.json();
      assert.equal(metaJson.ok, false);
      assert.match(metaJson.error, /shell metacharacters/i);
    } else {
      // Non-win32 fallback: non-executable file on PATH returns 500 JSON without crashing Hub
      const badBin = path.join(sandboxTmp, 'bad-bin');
      fs.mkdirSync(badBin, { recursive: true });
      const badCursor = path.join(badBin, 'cursor');
      fs.writeFileSync(badCursor, 'not-executable\n', 'utf8');
      fs.chmodSync(badCursor, 0o644);
      process.env.PATH = badBin;

      const failSpawn = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'cursor' }),
      });
      assert.equal(failSpawn.status, 500);
      const failBody = await failSpawn.json();
      assert.equal(failBody.ok, false);
      assert.equal((await fetch(`${ctx.url}/health`)).status, 200);
    }
  } finally {
    process.env.PATH = prevPath;
    await ctx.cleanup();
    fs.rmSync(sandboxTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 17. v2.2.0 Fact & Schema Integrity: zero retired/dead IDs, exact CLI setup
//     schemas, ACP commands, A2A streaming:false, MCP _meta clientInfo & Replay HTML
// ---------------------------------------------------------------------------

test('v2.2.0 Verified Schemas & Fact Integrity: zero dead/retired IDs, exact setup formats, ACP flags, A2A streaming:false, MCP _meta clientInfo & Replay markdown/monograms', async () => {
  // 17a. Zero hallucinated, retired, or shut-down IDs across presets & setup clients
  const banned = new Set([
    'gemini-3.5-pro',
    'grok-code-fast-1',
    'o4-mini',
    'mistral-vibe-cli-latest',
    'glm-5.4',
    'yi',
    'iflow',
  ]);
  for (const p of MODEL_PRESETS) {
    assert.equal(banned.has(p.id), false, `banned preset id found in MODEL_PRESETS: ${p.id}`);
    assert.equal(banned.has(p.defaultModel), false, `banned defaultModel on ${p.id}: ${p.defaultModel}`);
    for (const m of p.models || []) {
      assert.equal(banned.has(m), false, `banned model id on ${p.id}: ${m}`);
    }
  }
  for (const c of CLI_PRESETS) {
    assert.equal(banned.has(c.id), false, `banned id in CLI_PRESETS: ${c.id}`);
    assert.equal(banned.has(c.provider), false, `banned provider in CLI_PRESETS: ${c.provider}`);
    assert.equal(banned.has(c.command), false, `banned command in CLI_PRESETS: ${c.command}`);
  }
  for (const a of ACP_PRESETS) {
    assert.equal(banned.has(a.id), false, `banned id in ACP_PRESETS: ${a.id}`);
    assert.equal(banned.has(a.command), false, `banned command in ACP_PRESETS: ${a.command}`);
  }
  for (const sc of SUPPORTED_SETUP_CLIENTS) {
    assert.equal(banned.has(sc), false, `banned client in SUPPORTED_SETUP_CLIENTS: ${sc}`);
  }

  // 17b. Verified ACP commands: droid & copilot
  const droidAcp = ACP_PRESETS.find((p) => p.id === 'droid');
  assert.ok(droidAcp, 'droid ACP preset missing');
  assert.equal(droidAcp.command, 'droid');
  assert.deepEqual(droidAcp.args, ['exec', '--output-format', 'acp']);
  assert.equal(droidAcp.commandLine, 'droid exec --output-format acp');

  const copilotAcp = ACP_PRESETS.find((p) => p.id === 'copilot');
  assert.ok(copilotAcp, 'copilot ACP preset missing');
  assert.equal(copilotAcp.command, 'copilot');
  assert.deepEqual(copilotAcp.args, ['--acp', '--stdio']);
  assert.equal(copilotAcp.commandLine, 'copilot --acp --stdio');

  // 17c. Exact CLI setup schemas: copilot-cli, codebuddy, grok HTTP TOML, amp win32, windsurf global-only
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v22-schemas-'));
  const fakeHome = path.join(scratch, 'home');
  const fakeAppData = path.join(fakeHome, 'AppData', 'Roaming');
  const fakeProj = path.join(scratch, 'project');
  fs.mkdirSync(fakeAppData, { recursive: true });
  fs.mkdirSync(fakeProj, { recursive: true });

  let ctx = null;
  try {
    // copilot-cli user & project configs include type: 'local' & tools: ['*']
    const copilotUser = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: 'copilot-cli',
      scope: 'user',
      dryRun: false,
      detectCli: false,
    });
    assert.equal(copilotUser.ok, true);
    const copilotUserPath = path.join(fakeHome, '.copilot', 'mcp-config.json');
    assert.equal(copilotUser.results[0].path, copilotUserPath);
    const copilotUserJson = JSON.parse(fs.readFileSync(copilotUserPath, 'utf8'));
    assert.equal(copilotUserJson.mcpServers['agent-hub'].type, 'local');
    assert.deepEqual(copilotUserJson.mcpServers['agent-hub'].tools, ['*']);

    const copilotProj = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: 'copilot-cli',
      scope: 'project',
      dryRun: false,
      detectCli: false,
    });
    assert.equal(copilotProj.ok, true);
    const copilotProjPath = path.join(fakeProj, '.github', 'mcp.json');
    assert.equal(copilotProj.results[0].path, copilotProjPath);
    const copilotProjJson = JSON.parse(fs.readFileSync(copilotProjPath, 'utf8'));
    assert.equal(copilotProjJson.mcpServers['agent-hub'].type, 'local');
    assert.deepEqual(copilotProjJson.mcpServers['agent-hub'].tools, ['*']);

    const copilotHttp = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'mcp-config', '--client', 'copilot-cli', '--transport', 'http'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    const copilotHttpJson = JSON.parse(copilotHttp.stdout.slice(copilotHttp.stdout.indexOf('{')));
    assert.equal(copilotHttpJson.mcpServers['agent-hub'].type, 'http');
    assert.deepEqual(copilotHttpJson.mcpServers['agent-hub'].tools, ['*']);

    // codebuddy writes canonical ~/.codebuddy/.mcp.json (user) & .mcp.json (project)
    const cbUser = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: 'codebuddy',
      scope: 'user',
      dryRun: false,
      detectCli: false,
    });
    assert.equal(cbUser.ok, true);
    assert.equal(cbUser.results[0].path, path.join(fakeHome, '.codebuddy', '.mcp.json'));
    assert.equal(fs.existsSync(path.join(fakeHome, '.codebuddy', '.mcp.json')), true);
    assert.equal(fs.existsSync(path.join(fakeHome, '.codebuddy', 'mcp.json')), false);

    const cbProj = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: 'codebuddy',
      scope: 'project',
      dryRun: false,
      detectCli: false,
    });
    assert.equal(cbProj.ok, true);
    assert.equal(cbProj.results[0].path, path.join(fakeProj, '.mcp.json'));

    // grok HTTP TOML uses `headers = { Authorization = ... }` (never `http_headers`)
    const grokHttp = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'mcp-config', '--client', 'grok', '--transport', 'http'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    assert.equal(grokHttp.stderr.trim(), '');
    assert.match(grokHttp.stdout, /^headers = \{ Authorization = /m);
    assert.doesNotMatch(grokHttp.stdout, /\bhttp_headers\b/);

    const codexHttp = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'mcp-config', '--client', 'codex', '--transport', 'http'],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
    );
    assert.match(codexHttp.stdout, /^http_headers = \{ Authorization = /m);

    // amp uses %APPDATA%\amp\settings.json on win32 and ~/.config/amp/settings.json on linux/darwin
    const winList = listSetupClients({
      platform: 'win32',
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      detectCli: false,
    });
    const linuxList = listSetupClients({
      platform: 'linux',
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      detectCli: false,
    });
    const darwinList = listSetupClients({
      platform: 'darwin',
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      detectCli: false,
    });
    assert.equal(winList.clients.find((c) => c.id === 'amp').path, path.join(fakeAppData, 'amp', 'settings.json'));
    assert.equal(linuxList.clients.find((c) => c.id === 'amp').path, path.join(fakeHome, '.config', 'amp', 'settings.json'));
    assert.equal(darwinList.clients.find((c) => c.id === 'amp').path, path.join(fakeHome, '.config', 'amp', 'settings.json'));

    // windsurf is global-only (user scope only; project scope cleanly skipped)
    const projList = listSetupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      scope: 'project',
      detectCli: false,
    });
    const wsClient = projList.clients.find((c) => c.id === 'windsurf');
    assert.equal(wsClient.supportsProject, false);
    assert.equal(wsClient.path, null);
    const wsProjSetup = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      clients: 'windsurf',
      scope: 'project',
      dryRun: true,
      detectCli: false,
    });
    assert.equal(wsProjSetup.results[0].status, 'skipped');
    assert.match(wsProjSetup.results[0].reason, /--scope user/);

    // 17d. A2A card capabilities.streaming === true (v3.0 message/stream SSE)
    const unitCard = buildAgentCard({}, 'http://127.0.0.1:18790');
    assert.equal(unitCard.capabilities.streaming, true);

    ctx = await startTestHub();
    const liveCard = await (await fetch(`${ctx.url}/.well-known/agent-card.json`)).json();
    assert.equal(liveCard.capabilities.streaming, true);

    // 17e. MCP 2026-07-28 server/discover reads _meta['io.modelcontextprotocol/clientInfo'].name
    const metaDisc = await ctx.mcpRpc(
      'server/discover',
      {
        _meta: {
          'io.modelcontextprotocol/clientInfo': {
            name: 'mcp-2026-meta-client',
            version: '2.2.0',
          },
        },
      },
      { agent: 'gemini' },
    );
    assert.equal(metaDisc.status, 200);
    const agentsAfterDisc = await (await fetch(`${ctx.url}/api/agents`, { headers: ctx.bearer })).json();
    const gemRow = agentsAfterDisc.agents.find((a) => a.id === 'gemini');
    assert.ok(gemRow, 'gemini row must exist after server/discover');
    assert.equal(gemRow.client, 'mcp-2026-meta-client');

    // 17f. exportReplayHtml: inline bold/code DOM renderer + Radar monograms + exact SHA-256 CSP
    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        channel: 'work',
        sender: 'claude',
        to: ['codex'],
        body: 'Verify **bold-check** and `inline_code_check()` safely without <script>alert(1)</script> for @codex.',
      }),
    });
    const replayRes = await fetch(`${ctx.url}/api/export?format=replay&channel=work`, { headers: ctx.bearer });
    assert.equal(replayRes.status, 200);
    const replayCsp = replayRes.headers.get('content-security-policy') || '';
    const replayHtml = await replayRes.text();

    assert.ok(!replayCsp.includes('unsafe-inline'), 'Replay CSP must never allow unsafe-inline');
    assert.ok(!replayCsp.includes('unsafe-eval'), 'Replay CSP must never allow unsafe-eval');
    const styleBodies = extractExactTagBodies(replayHtml, 'style');
    const scriptBodies = extractExactTagBodies(replayHtml, 'script');
    assert.ok(styleBodies.length === 1 && scriptBodies.length === 1);
    const expectedStyleHash = crypto.createHash('sha256').update(styleBodies[0], 'utf8').digest('base64');
    const expectedScriptHash = crypto.createHash('sha256').update(scriptBodies[0], 'utf8').digest('base64');
    assert.ok(replayCsp.includes(`'sha256-${expectedStyleHash}'`), 'Replay CSP header style-src hash must match');
    assert.ok(replayCsp.includes(`'sha256-${expectedScriptHash}'`), 'Replay CSP header script-src hash must match');
    assert.ok(replayHtml.includes(`'sha256-${expectedStyleHash}'`), 'Replay meta CSP style-src hash must match');
    assert.ok(replayHtml.includes(`'sha256-${expectedScriptHash}'`), 'Replay meta CSP script-src hash must match');

    // Pure DOM inline markdown renderer (bold + code, zero innerHTML) & Radar monograms + Hub node
    const replayJs = scriptBodies[0];
    assert.equal(replayJs.includes('innerHTML'), false, 'Replay HTML must never use innerHTML');
    assert.ok(replayJs.includes('appendInlineMarkdown'), 'Replay HTML must render inline markdown');
    assert.ok(replayJs.includes('createElement("strong")') && replayJs.includes('inline-bold'));
    assert.ok(replayJs.includes('createElement("code")') && replayJs.includes('inline-code'));
    assert.ok(replayJs.includes('agentMonogram') && replayJs.includes('claude: "CL"') && replayJs.includes('codex: "CX"'));
    assert.ok(replayJs.includes('radar-hub') && replayJs.includes('radar-glyph'));
    assert.ok(replayHtml.includes('bold-check') && replayHtml.includes('inline_code_check()'));
    assert.equal(replayHtml.includes('<script>alert(1)</script>'), false, 'Raw script tags in message body must be safely escaped in embedded JSON');
  } finally {
    if (ctx) await ctx.cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 18. v2.2.1 Live Version Badge, About & Diagnostics API, Opt-In Update Check,
//     compareSemver(), and /about + /version Slash Commands
// ---------------------------------------------------------------------------

test('v2.2.1 compareSemver(): handles v-prefixes, multi-digit versions, prereleases, and build metadata', () => {
  assert.equal(compareSemver('2.2.1', '2.2.1'), 0);
  assert.equal(compareSemver('v2.2.1', '2.2.1'), 0);
  assert.equal(compareSemver('2.2.1+build.42', '2.2.1'), 0);
  assert.equal(compareSemver('2.2.1', '2.2.0'), 1);
  assert.equal(compareSemver('2.2.0', '2.2.1'), -1);
  assert.equal(compareSemver('2.3.0', '2.2.9'), 1);
  assert.equal(compareSemver('2.10.0', '2.2.0'), 1);
  assert.equal(compareSemver('3.0.0', '2.99.99'), 1);
  assert.equal(compareSemver('2.2.1-rc.1', '2.2.1'), -1);
  assert.equal(compareSemver('2.2.1', '2.2.1-rc.1'), 1);
  assert.equal(compareSemver('2.2.1-beta.2', '2.2.1-beta.10'), -1);
  assert.equal(compareSemver('2.2.1-alpha.1', '2.2.1-beta.1'), -1);
});

test('v2.2.1 About API, opt-in update check (mocked, zero network), UI modal markup, sanitized diagnostics & /about + /version slash commands', async () => {
  let mockFetchMode = 'up-to-date';
  let seenHeaders = null;
  const mockFetch = async (_url, opts = {}) => {
    seenHeaders = opts.headers || null;
    if (mockFetchMode === 'offline') {
      throw new Error('ECONNREFUSED');
    }
    if (mockFetchMode === 'ratelimit') {
      return { ok: false, status: 403, json: async () => ({ message: 'rate limit' }) };
    }
    if (mockFetchMode === 'newer') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v9.9.0',
          html_url: 'https://github.com/MythikWolf/agent-hub/releases/tag/v9.9.0',
          published_at: '2026-12-15T00:00:00Z',
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: `v${VERSION}`,
        html_url: `https://github.com/MythikWolf/agent-hub/releases/tag/v${VERSION}`,
        published_at: '2026-12-01T12:00:00Z',
      }),
    };
  };

  const ctx = await startTestHub({ fetchImpl: mockFetch });
  try {
    // Unauthenticated /api/about must return 401
    const unauth = await fetch(`${ctx.url}/api/about`);
    assert.equal(unauth.status, 401);

    // Authenticated GET /api/about returns complete live metadata & counts
    const res = await fetch(`${ctx.url}/api/about`, { headers: ctx.bearer });
    assert.equal(res.status, 200);
    const about = await res.json();

    assert.equal(about.name, 'Agent Hub');
    assert.equal(about.version, VERSION);
    assert.equal(about.node, process.version);
    assert.equal(about.platform, process.platform);
    assert.equal(about.arch, process.arch);
    assert.equal(typeof about.uptime_sec, 'number');
    assert.ok(about.uptime_sec >= 0);
    assert.equal(about.bind, '127.0.0.1');
    assert.ok(Number.isInteger(about.port) && about.port > 0);
    assert.equal(about.data_dir, ctx.dataDir);
    assert.equal(about.zero_telemetry, true);
    assert.equal(about.zero_dependencies, true);
    assert.equal(about.license, 'MIT');
    assert.deepEqual(about.protocols, {
      mcp: LATEST_MCP_VERSION,
      mcp_apps: 'SEP-1865',
      a2a: '1.0',
    });
    assert.equal(about.counts.mcp_tools, MCP_TOOLS.length);
    assert.equal(about.counts.setup_clients, SUPPORTED_SETUP_CLIENTS.length);
    assert.equal(about.counts.model_presets, MODEL_PRESETS.length);
    assert.equal(about.counts.acp_presets, ACP_PRESETS.length);
    assert.equal(about.counts.cli_presets, CLI_PRESETS.length);
    assert.ok(about.counts.channels >= 1);
    assert.ok(about.counts.messages >= 1);
    assert.ok(about.counts.agents >= 1);
    assert.equal(about.links.repo, 'https://github.com/MythikWolf/agent-hub');
    assert.equal(about.links.releases, 'https://github.com/MythikWolf/agent-hub/releases');
    assert.equal(about.links.docs, 'https://github.com/MythikWolf/agent-hub/blob/main/docs/STUDIO.md');

    // Creating a claim, finding, and memory updates live /api/about counts
    ctx.hub.db.claimTarget({ scope_key: 'about:test-scope', owner: 'claude', target: 'test scope' });
    ctx.hub.db.logFinding({ dedupe_key: 'about:test-finding', title: 'Test finding', owner: 'claude' });
    ctx.hub.db.saveMemory({ agent_id: 'claude', scope: 'shared', content: 'Remember to test /api/about counts.' });
    const aboutAfter = await (await fetch(`${ctx.url}/api/about`, { headers: ctx.bearer })).json();
    assert.equal(aboutAfter.counts.claims, about.counts.claims + 1);
    assert.equal(aboutAfter.counts.findings, about.counts.findings + 1);
    assert.equal(aboutAfter.counts.memories, about.counts.memories + 1);

    // Strictly opt-in GET /api/about/check-update (never called until requested!)
    assert.equal(seenHeaders, null, 'check-update must never run automatically in the background');

    // Up-to-date
    mockFetchMode = 'up-to-date';
    const upToDate = await (await fetch(`${ctx.url}/api/about/check-update`, { headers: ctx.bearer })).json();
    assert.equal(upToDate.ok, true);
    assert.equal(upToDate.current, VERSION);
    assert.equal(upToDate.latest, VERSION);
    assert.equal(upToDate.update_available, false);
    assert.equal(seenHeaders['User-Agent'], `agent-hub/${VERSION}`);

    // Newer release available
    mockFetchMode = 'newer';
    const newer = await (await fetch(`${ctx.url}/api/about/check-update`, { headers: ctx.bearer })).json();
    assert.equal(newer.ok, true);
    assert.equal(newer.latest, '9.9.0');
    assert.equal(newer.update_available, true);
    assert.match(newer.release_url, /releases\/tag\/v9\.9\.0$/);

    // Rate-limit handled gracefully without crashing
    mockFetchMode = 'ratelimit';
    const rateLim = await (await fetch(`${ctx.url}/api/about/check-update`, { headers: ctx.bearer })).json();
    assert.equal(rateLim.ok, false);
    assert.equal(rateLim.current, VERSION);
    assert.match(rateLim.error, /rate limit/i);

    // Offline handled gracefully without crashing
    mockFetchMode = 'offline';
    const offline = await (await fetch(`${ctx.url}/api/about/check-update`, { headers: ctx.bearer })).json();
    assert.equal(offline.ok, false);
    assert.equal(offline.current, VERSION);
    assert.match(offline.error, /offline|reach/i);

    // HTML contains #versionBadge (no hardcoded version) & #aboutDialog & Settings About entry point
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/public/index.html'), 'utf8');
    assert.match(indexHtml, /id="versionBadge"[^>]*>v…<\/button>/);
    assert.match(indexHtml, /id="aboutDialog"/);
    assert.match(indexHtml, /id="settingsAboutBtn"/);
    assert.match(indexHtml, /id="copyDiagBtn"/);
    assert.match(indexHtml, /id="checkUpdatesBtn"/);

    // Slash commands /about and /version parse cleanly and have zeroArg autocomplete
    assert.equal(parseSlashCommand('/about', {}).command, 'about');
    assert.equal(parseSlashCommand('/version', {}).command, 'version');
    const aboutMatches = matchSlashCommands('/ab');
    assert.ok(aboutMatches.some((m) => m.title === '/about' && m.zeroArg === true));
    const versionMatches = matchSlashCommands('/ver');
    assert.ok(versionMatches.some((m) => m.title === '/version' && m.zeroArg === true));

    // Sanitized diagnostics markdown NEVER leaks data_dir, local paths, or secrets
    const diagMd = buildAboutDiagnosticsMarkdown(aboutAfter);
    assert.ok(diagMd.includes(`v${VERSION}`));
    assert.ok(diagMd.includes('MCP 2026-07-28'));
    assert.ok(diagMd.includes('Zero Telemetry'));
    assert.equal(diagMd.includes(ctx.dataDir), false, 'diagnostics markdown must never leak data_dir');
    assert.equal(diagMd.includes(ctx.token), false, 'diagnostics markdown must never leak auth tokens');
    assert.equal(formatUptime(42), '42s');
    assert.equal(formatUptime(125), '2m 5s');
    assert.equal(formatUptime(7320), '2h 2m');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 19. v2.3.0 Shared Secrets Vault (27 MCP tools, ACLs, trace redaction & REST)
// ---------------------------------------------------------------------------

test('v2.3.0 Shared Secrets Vault: 27 MCP tools, legacy ["*"] & scoped allowed_agents ACLs, mcpTraces redaction, reveal no-store & CRUD', async () => {
  const ctx = await startTestHub();
  try {
    // 19a. Verify 45 MCP tools including hub_secret_list and hub_secret_get
    assert.equal(MCP_TOOLS.length, 45);
    const toolsList = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '2026-07-28' });
    assert.equal(toolsList.status, 200);
    const toolNames = new Set(toolsList.json.result.tools.map((t) => t.name));
    assert.equal(toolsList.json.result.tools.length, 45);
    assert.ok(toolNames.has('hub_secret_list'));
    assert.ok(toolNames.has('hub_secret_get'));

    const scopedVal = 'vault_test_scoped_value_alpha_9481';
    const legacyVal = 'vault_test_legacy_star_value_7723';
    const openVal = 'vault_test_open_team_value_5512';

    // 19b. Non-owner bearer token cannot create or reveal secrets (403)
    const unauthCreate = await fetch(`${ctx.url}/api/secrets`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({ name: 'scoped_secret', value: scopedVal, allowed_agents: ['claude'] }),
    });
    assert.equal(unauthCreate.status, 403);

    // Owner creates scoped secret (allowed_agents: ['claude']) with announce=true
    const createScoped = await fetch(`${ctx.url}/api/secrets`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        name: 'scoped_secret',
        value: scopedVal,
        description: 'Scoped test credential',
        allowed_agents: ['claude'],
        announce: true,
      }),
    });
    assert.equal(createScoped.status, 201);
    const createScopedJson = await createScoped.json();
    assert.equal(createScopedJson.ok, true);
    assert.equal(createScopedJson.secret.name, 'scoped_secret');
    assert.equal(createScopedJson.secret.has_value, true);
    assert.deepEqual(createScopedJson.secret.allowed_agents, ['claude']);
    assert.equal(JSON.stringify(createScopedJson).includes(scopedVal), false, 'POST /api/secrets must never echo plaintext');

    // Owner creates legacy ["*"] secret and simulates pre-migration DB row storing literal '["*"]'
    const createLegacy = await fetch(`${ctx.url}/api/secrets`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        name: 'legacy_star_secret',
        value: legacyVal,
        description: 'Legacy wildcard ACL secret',
        allowed_agents: ['*'],
      }),
    });
    assert.equal(createLegacy.status, 201);
    ctx.hub.db.db
      .prepare("UPDATE shared_secrets SET allowed_agents_json = '[\"*\"]' WHERE name = ?")
      .run('legacy_star_secret');

    // Owner creates unrestricted secret (empty allowed_agents: [])
    const createOpen = await fetch(`${ctx.url}/api/secrets`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        name: 'open_team_secret',
        value: openVal,
        description: 'All-agent shared secret',
        allowed_agents: [],
      }),
    });
    assert.equal(createOpen.status, 201);

    // 19c. GET /api/secrets returns metadata + has_value, NEVER plaintext
    const listRes = await fetch(`${ctx.url}/api/secrets`, { headers: ctx.bearer });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get('cache-control'), 'no-store');
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.equal(listJson.secrets.length, 3);
    assert.ok(listJson.secrets.every((s) => s.has_value === true && s.value === undefined));
    const listDump = JSON.stringify(listJson);
    assert.equal(listDump.includes(scopedVal), false);
    assert.equal(listDump.includes(legacyVal), false);
    assert.equal(listDump.includes(openVal), false);

    // 19d. MCP hub_secret_list respects ACLs and never exposes plaintext
    const claudeList = await ctx.mcpRpc('tools/call', { name: 'hub_secret_list', arguments: {} }, { agent: 'claude' });
    assert.equal(claudeList.json.result.isError, false);
    const claudeSecretNames = claudeList.json.result.structuredContent.secrets.map((s) => s.name);
    assert.ok(claudeSecretNames.includes('scoped_secret'));
    assert.ok(claudeSecretNames.includes('legacy_star_secret'));
    assert.ok(claudeSecretNames.includes('open_team_secret'));
    assert.equal(JSON.stringify(claudeList.json).includes(scopedVal), false);

    const codexList = await ctx.mcpRpc('tools/call', { name: 'hub_secret_list', arguments: {} }, { agent: 'codex' });
    assert.equal(codexList.json.result.isError, false);
    const codexSecretNames = codexList.json.result.structuredContent.secrets.map((s) => s.name);
    assert.equal(codexSecretNames.includes('scoped_secret'), false, 'codex must not see claude-only secret');
    assert.ok(codexSecretNames.includes('legacy_star_secret'), 'legacy ["*"] ACL must allow codex');
    assert.ok(codexSecretNames.includes('open_team_secret'), 'empty allowed_agents must allow codex');

    // 19e. MCP hub_secret_get enforces allow/deny + legacy ["*"] ACL
    const claudeGet = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_secret_get', arguments: { name: 'scoped_secret' } },
      { agent: 'claude' },
    );
    assert.equal(claudeGet.json.result.isError, false);
    assert.equal(claudeGet.json.result.structuredContent.value, scopedVal);

    const codexDenied = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_secret_get', arguments: { name: 'scoped_secret' } },
      { agent: 'codex' },
    );
    assert.equal(codexDenied.json.result.isError, true);
    assert.match(codexDenied.json.result.content[0].text, /not authorized/i);

    const codexLegacyGet = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_secret_get', arguments: { name: 'legacy_star_secret' } },
      { agent: 'codex' },
    );
    assert.equal(codexLegacyGet.json.result.isError, false);
    assert.equal(codexLegacyGet.json.result.structuredContent.value, legacyVal);

    // 19f. mcpTraces MUST NEVER contain secret plaintext and must zero out response_bytes for hub_secret_get
    const tracesRes = await fetch(`${ctx.url}/api/mcp/traces?tool=hub_secret_get`, { headers: ctx.bearer });
    assert.equal(tracesRes.status, 200);
    const tracesJson = await tracesRes.json();
    assert.ok(tracesJson.traces.length >= 3);
    for (const tr of tracesJson.traces) {
      assert.equal(tr.response_bytes, 0, 'hub_secret_get trace must suppress response_bytes');
    }
    const tracesDump = JSON.stringify(tracesJson);
    assert.equal(tracesDump.includes(scopedVal), false, 'secret plaintext must NEVER appear in mcpTraces');
    assert.equal(tracesDump.includes(legacyVal), false, 'legacy secret plaintext must NEVER appear in mcpTraces');

    // Chat messages (including announce=true notice) must never contain plaintext
    const msgsJson = await (await fetch(`${ctx.url}/api/messages?channel=general&limit=20`, { headers: ctx.bearer })).json();
    assert.equal(JSON.stringify(msgsJson).includes(scopedVal), false, 'secret announcement must never contain plaintext');

    // 19g. POST /api/secrets/:name/reveal requires owner and sets Cache-Control: no-store
    const unauthReveal = await fetch(`${ctx.url}/api/secrets/scoped_secret/reveal`, {
      method: 'POST',
      headers: ctx.bearer,
    });
    assert.equal(unauthReveal.status, 403);

    const revealRes = await fetch(`${ctx.url}/api/secrets/scoped_secret/reveal`, {
      method: 'POST',
      headers: ctx.owner,
    });
    assert.equal(revealRes.status, 200);
    assert.equal(revealRes.headers.get('cache-control'), 'no-store');
    const revealJson = await revealRes.json();
    assert.equal(revealJson.ok, true);
    assert.equal(revealJson.name, 'scoped_secret');
    assert.equal(revealJson.value, scopedVal);

    // Verify access audit log captured set, get, denied, and reveal
    const auditRes = await fetch(`${ctx.url}/api/secrets/scoped_secret/audit`, { headers: ctx.owner });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    const actions = new Set(auditJson.log.map((e) => e.action));
    assert.ok(actions.has('set'));
    assert.ok(actions.has('get'));
    assert.ok(actions.has('denied'));
    assert.ok(actions.has('reveal'));

    // Verify /api/about counts.secrets reflects 3 stored secrets
    const aboutBeforeDel = await (await fetch(`${ctx.url}/api/about`, { headers: ctx.bearer })).json();
    assert.equal(aboutBeforeDel.counts.secrets, 3);
    assert.equal(aboutBeforeDel.counts.mcp_tools, 45);

    // 19h. DELETE /api/secrets/:name removes metadata + keychain value
    const delRes = await fetch(`${ctx.url}/api/secrets/scoped_secret`, {
      method: 'DELETE',
      headers: ctx.owner,
    });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.ok, true);
    assert.equal(delJson.deleted, true);

    const revealAfterDel = await fetch(`${ctx.url}/api/secrets/scoped_secret/reveal`, {
      method: 'POST',
      headers: ctx.owner,
    });
    assert.equal(revealAfterDel.status, 404);

    const getAfterDel = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_secret_get', arguments: { name: 'scoped_secret' } },
      { agent: 'claude' },
    );
    assert.equal(getAfterDel.json.result.isError, true);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 20. v2.3.0 Git Worktrees (Isolation, Diff, 409 Conflict Abort, Clean Merge & Guards)
// ---------------------------------------------------------------------------

test('v2.3.0 Git Worktrees: create, .git/info/exclude, diff, 409 conflict with clean main tree, clean merge, delete & security refusals', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-wt-repo-'));
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-nongit-'));
  const git = (args, cwd = repoDir) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

  let ctx = null;
  let nonGitCtx = null;
  try {
    // Initialize isolated temp git repository on branch main
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'verifier@agent-hub.local']);
    git(['config', 'user.name', 'Agent Hub Verifier']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['config', 'core.autocrlf', 'false']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Temp Repo\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'base line\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'initial commit']);

    ctx = await startTestHub({ rootDir: repoDir });

    // 20a. Non-git workspace gracefully returns is_git: false
    nonGitCtx = await startTestHub({ rootDir: nonGitDir });
    const nonGitRes = await fetch(`${nonGitCtx.url}/api/worktrees`, { headers: nonGitCtx.bearer });
    assert.equal(nonGitRes.status, 200);
    const nonGitJson = await nonGitRes.json();
    assert.equal(nonGitJson.ok, true);
    assert.equal(nonGitJson.is_git, false);
    assert.deepEqual(nonGitJson.worktrees, []);

    // 20b. Slug injection & main worktree deletion refusals
    for (const badPayload of [
      { agent: 'claude', slug: '../evil' },
      { agent: '../evil', slug: 'ok-slug' },
      { agent: 'claude', slug: 'bad.lock' },
      { agent: 'claude', slug: 'a/b' },
    ]) {
      const badCreate = await fetch(`${ctx.url}/api/worktrees`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify(badPayload),
      });
      assert.equal(badCreate.status, 400, `expected 400 for invalid slug payload ${JSON.stringify(badPayload)}`);
    }

    const delMain = await fetch(`${ctx.url}/api/worktrees/main`, {
      method: 'DELETE',
      headers: ctx.owner,
    });
    assert.equal(delMain.status, 400, 'deleting main worktree must be refused');

    const delInjected = await fetch(`${ctx.url}/api/worktrees/..%2Fevil`, {
      method: 'DELETE',
      headers: ctx.owner,
    });
    assert.equal(delInjected.status, 400, 'path-traversal worktree id must be refused');

    // 20c. Create isolated agent worktree & verify .git/info/exclude contains .agent-hub-worktrees/
    const createRes = await fetch(`${ctx.url}/api/worktrees`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ agent: 'claude', slug: 'feature-a' }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.worktree.id, 'claude-feature-a');
    assert.equal(createdJson.worktree.branch, 'agent/claude/feature-a');
    assert.equal(createdJson.worktree.managed, true);

    const excludePath = path.join(repoDir, '.git', 'info', 'exclude');
    assert.equal(fs.existsSync(excludePath), true);
    const excludeContent = fs.readFileSync(excludePath, 'utf8');
    assert.ok(
      excludeContent.split(/\r?\n/).some((line) => line.trim() === '.agent-hub-worktrees/'),
      '.git/info/exclude must contain .agent-hub-worktrees/',
    );

    // 20d. Edit & commit inside worktree, then inspect GET /api/worktrees/:id/diff
    const wtPath = createdJson.worktree.path;
    fs.writeFileSync(path.join(wtPath, 'shared.txt'), 'claude worktree change\n', 'utf8');
    fs.writeFileSync(path.join(wtPath, 'feature.txt'), 'new worktree file\n', 'utf8');
    git(['add', '.'], wtPath);
    git(['commit', '-m', 'claude edits shared and adds feature'], wtPath);

    const diffRes = await fetch(`${ctx.url}/api/worktrees/claude-feature-a/diff`, { headers: ctx.bearer });
    assert.equal(diffRes.status, 200);
    const diffJson = await diffRes.json();
    assert.equal(diffJson.ok, true);
    assert.equal(diffJson.files_changed, 2);
    assert.ok(diffJson.additions >= 2);
    assert.match(diffJson.diff, /\+claude worktree change/);
    assert.match(diffJson.diff, /\+new worktree file/);

    // 20e. Create conflicting commit on main -> merge must return HTTP 409 AND leave main tree completely clean
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'main conflicting change\n', 'utf8');
    git(['add', 'shared.txt'], repoDir);
    git(['commit', '-m', 'main conflicting edit'], repoDir);

    const conflictMerge = await fetch(`${ctx.url}/api/worktrees/claude-feature-a/merge`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ strategy: 'merge' }),
    });
    assert.equal(conflictMerge.status, 409);
    const conflictJson = await conflictMerge.json();
    assert.equal(conflictJson.ok, false);
    assert.equal(conflictJson.conflict, true);

    assert.equal(git(['status', '--porcelain'], repoDir), '', 'main working tree must stay clean after 409 conflict abort');
    assert.equal(fs.existsSync(path.join(repoDir, '.git', 'MERGE_HEAD')), false, 'MERGE_HEAD must be cleaned up');

    // 20f. Clean worktree create -> edit -> commit -> diff -> merge -> DELETE
    const createClean = await fetch(`${ctx.url}/api/worktrees`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ agent: 'codex', slug: 'clean-fix' }),
    });
    assert.equal(createClean.status, 201);
    const cleanWt = (await createClean.json()).worktree;
    assert.equal(cleanWt.id, 'codex-clean-fix');

    fs.writeFileSync(path.join(cleanWt.path, 'clean.txt'), 'clean merge payload\n', 'utf8');
    git(['add', 'clean.txt'], cleanWt.path);
    git(['commit', '-m', 'add clean.txt'], cleanWt.path);

    const cleanDiff = await (await fetch(`${ctx.url}/api/worktrees/codex-clean-fix/diff`, { headers: ctx.bearer })).json();
    assert.equal(cleanDiff.files_changed, 1);
    assert.equal(cleanDiff.additions, 1);
    assert.match(cleanDiff.diff, /\+clean merge payload/);

    const cleanMerge = await fetch(`${ctx.url}/api/worktrees/codex-clean-fix/merge`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ strategy: 'merge', remove_after: false }),
    });
    assert.equal(cleanMerge.status, 200);
    const cleanMergeJson = await cleanMerge.json();
    assert.equal(cleanMergeJson.ok, true);
    assert.equal(cleanMergeJson.merged, true);
    assert.equal(fs.readFileSync(path.join(repoDir, 'clean.txt'), 'utf8').replace(/\r\n/g, '\n'), 'clean merge payload\n');

    const delClean = await fetch(`${ctx.url}/api/worktrees/codex-clean-fix`, {
      method: 'DELETE',
      headers: ctx.owner,
    });
    assert.equal(delClean.status, 200);
    const delCleanJson = await delClean.json();
    assert.equal(delCleanJson.ok, true);
    assert.equal(delCleanJson.removed, true);
    assert.equal(delCleanJson.branch_deleted, true);
    assert.equal(fs.existsSync(cleanWt.path), false);

    // Force-remove the unmerged conflicting worktree cleanly
    const delConflict = await fetch(`${ctx.url}/api/worktrees/claude-feature-a?force=true`, {
      method: 'DELETE',
      headers: ctx.owner,
    });
    assert.equal(delConflict.status, 200);
    assert.equal(fs.existsSync(wtPath), false);
  } finally {
    if (nonGitCtx) await nonGitCtx.cleanup();
    if (ctx) await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    fs.rmSync(nonGitDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 21. v2.3.0 Token Usage Telemetry & Dollar Budget Guard
// ---------------------------------------------------------------------------

test('v2.3.0 Token Usage & Budget Guard: GET /api/usage aggregation, maxBudgetUsd validation & live auto-pause / resume', async () => {
  // 21a. Schema validation for maxBudgetUsd
  const validCfg = normalizeAgentConfig({
    id: 'budget-valid',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:9999/v1',
    model: 'gpt-5.4',
    maxBudgetUsd: 2.5,
  });
  assert.equal(validCfg.maxBudgetUsd, 2.5);
  const snakeCfg = normalizeAgentConfig({
    id: 'budget-snake',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:9999/v1',
    model: 'gpt-5.4',
    max_budget_usd: 1.25,
  });
  assert.equal(snakeCfg.maxBudgetUsd, 1.25);
  const clearCfg = normalizeAgentConfig({ maxBudgetUsd: '' }, validCfg);
  assert.equal(clearCfg.maxBudgetUsd, null);

  for (const badBudget of [0, -1, -0.01, 10001, 'not-a-number', Infinity]) {
    assert.throws(
      () =>
        normalizeAgentConfig({
          id: 'budget-bad',
          provider: 'openai-compat',
          baseUrl: 'http://127.0.0.1:9999/v1',
          model: 'gpt-5.4',
          maxBudgetUsd: badBudget,
        }),
      /maxBudgetUsd must be a positive number/i,
      `expected maxBudgetUsd=${String(badBudget)} to be rejected`,
    );
  }

  // 21b. Live RunnerManager budget-pause & /api/usage aggregation with fake session
  const turnPlan = [
    { costUsd: 0.6, input_tokens: 4000, output_tokens: 1500, reply: 'Turn 1 complete.' },
    { costUsd: 0.55, input_tokens: 3000, output_tokens: 1000, reply: 'Turn 2 pushes over $1.00 cap.' },
    { costUsd: 0.2, input_tokens: 1000, output_tokens: 500, reply: 'Turn 3 after budget raised.' },
  ];
  let sendTurnCount = 0;

  const sessionFactory = (_provider, { config }) => {
    const sess = new EventEmitter();
    sess.alive = true;
    sess.persistent = true;
    sess.sendTurn = () => {
      const idx = sendTurnCount++;
      const step = turnPlan[idx] || { costUsd: 0.1, input_tokens: 100, output_tokens: 50, reply: 'Extra turn.' };
      setTimeout(() => {
        sess.emit('turn_end', {
          ok: true,
          resultText: step.reply,
          model: config.model,
          costUsd: step.costUsd,
          usage: { input_tokens: step.input_tokens, output_tokens: step.output_tokens },
          sessionId: `sess_${idx + 1}`,
          denials: [],
        });
      }, 15);
    };
    sess.interrupt = () => true;
    sess.stop = () => {
      sess.alive = false;
    };
    return sess;
  };

  const ctx = await startTestHub({ runnersEnabled: true, runnerSessionFactory: sessionFactory });
  try {
    // Invalid maxBudgetUsd over REST returns 400
    const badAgentRes = await fetch(`${ctx.url}/api/runner/agents`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        id: 'bad-budget',
        provider: 'openai-compat',
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'gpt-5.4',
        maxBudgetUsd: -5,
      }),
    });
    assert.equal(badAgentRes.status, 400);

    // Create budget-guarded runner ($1.00 cap)
    const createAgent = await fetch(`${ctx.url}/api/runner/agents`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({
        id: 'budget-bot',
        provider: 'openai-compat',
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'gpt-5.4',
        maxBudgetUsd: 1.0,
        channels: ['work'],
        trigger: 'mention',
      }),
    });
    assert.equal(createAgent.status, 201);

    // Seed usage for a second agent/model directly so multi-agent & multi-model rollups are verified
    ctx.hub.db.recordRunnerUsage({
      workspace_id: 'default',
      agent_id: 'claude',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      input_tokens: 12000,
      output_tokens: 3000,
      cost_usd: 0.45,
      turn_ok: true,
    });

    const waitRunsCount = async (expectedCount) => {
      for (let i = 0; i < 160; i++) {
        const res = await (await fetch(`${ctx.url}/api/runner/runs?agent=budget-bot`, { headers: ctx.bearer })).json();
        const runs = res.runs || [];
        if (runs.length >= expectedCount && runs.every((r) => r.status !== 'running' && r.status !== 'queued')) {
          return runs;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for ${expectedCount} runs for budget-bot`);
    };

    // Turn 1: $0.60 (< $1.00 cap, stays active)
    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ channel: 'work', sender: 'human', body: '@budget-bot run step 1' }),
    });
    const runs1 = await waitRunsCount(1);
    assert.equal(runs1[0].status, 'done');
    assert.equal(sendTurnCount, 1);

    const usage1 = await (await fetch(`${ctx.url}/api/usage`, { headers: ctx.bearer })).json();
    assert.equal(usage1.ok, true);
    assert.equal(usage1.total_cost_usd, 1.05);
    assert.equal(usage1.total_input_tokens, 16000);
    assert.equal(usage1.total_output_tokens, 4500);
    assert.equal(usage1.turns, 2);

    const botRow1 = usage1.by_agent.find((a) => a.agent_id === 'budget-bot');
    const claudeRow1 = usage1.by_agent.find((a) => a.agent_id === 'claude');
    assert.ok(botRow1 && claudeRow1);
    assert.equal(botRow1.cost_usd, 0.6);
    assert.equal(botRow1.max_budget_usd, 1);
    assert.equal(botRow1.budget_paused, false);
    assert.equal(claudeRow1.cost_usd, 0.45);

    const gptModel = usage1.by_model.find((m) => m.model === 'gpt-5.4');
    const sonnetModel = usage1.by_model.find((m) => m.model === 'claude-sonnet-4-6');
    assert.ok(gptModel && sonnetModel);
    assert.equal(gptModel.cost_usd, 0.6);
    assert.equal(sonnetModel.cost_usd, 0.45);

    // Turn 2: +$0.55 -> cumulative $1.15 >= $1.00 -> MUST auto-pause budget-bot!
    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ channel: 'work', sender: 'human', body: '@budget-bot run step 2' }),
    });
    const runs2 = await waitRunsCount(2);
    assert.equal(runs2[0].status, 'done');
    assert.equal(sendTurnCount, 2);

    const agentsAfterCap = await (await fetch(`${ctx.url}/api/runner/agents`, { headers: ctx.bearer })).json();
    const botAgent = agentsAfterCap.agents.find((a) => a.config.id === 'budget-bot');
    assert.equal(botAgent.state.status, 'budget_paused');
    assert.equal(botAgent.state.budget_paused, true);

    const usage2 = await (await fetch(`${ctx.url}/api/usage`, { headers: ctx.bearer })).json();
    assert.equal(usage2.total_cost_usd, 1.6);
    const botRow2 = usage2.by_agent.find((a) => a.agent_id === 'budget-bot');
    assert.equal(botRow2.cost_usd, 1.15);
    assert.equal(botRow2.budget_paused, true);

    // Verify #general received the budget-exceeded alert mentioning @human
    const genMsgs = await (await fetch(`${ctx.url}/api/messages?channel=general&limit=20`, { headers: ctx.bearer })).json();
    const budgetAlert = genMsgs.messages.find((m) => m.meta?.budget_exceeded === true && m.meta?.agent_id === 'budget-bot');
    assert.ok(budgetAlert, '#general must receive a budget_exceeded alert');
    assert.match(budgetAlert.body, /automatically paused/i);

    // Turn 3 while paused MUST be blocked (not_started, sendTurn NOT invoked)
    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ channel: 'work', sender: 'human', body: '@budget-bot should stay paused' }),
    });
    const runs3 = await waitRunsCount(3);
    assert.equal(runs3[0].status, 'not_started');
    assert.match(runs3[0].error, /budget cap reached/i);
    assert.equal(sendTurnCount, 2, 'budget-paused runner must not execute new turns');

    // Raising maxBudgetUsd clears budget_paused and allows turns again
    const raiseRes = await fetch(`${ctx.url}/api/runner/agents/budget-bot`, {
      method: 'PATCH',
      headers: ctx.owner,
      body: JSON.stringify({ maxBudgetUsd: 5.0 }),
    });
    assert.equal(raiseRes.status, 200);
    const raised = await raiseRes.json();
    assert.equal(raised.agent.state.budget_paused, false);
    assert.notEqual(raised.agent.state.status, 'budget_paused');

    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ channel: 'work', sender: 'human', body: '@budget-bot resumed after cap raise' }),
    });
    const runs4 = await waitRunsCount(4);
    assert.equal(runs4[0].status, 'done');
    assert.equal(sendTurnCount, 3);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 22. v2.3.0 Push Webhooks (OFF default, token masking, SSRF guard & loopback delivery)
// ---------------------------------------------------------------------------

test('v2.3.0 Push Webhooks: OFF by default, token masked as has_token, SSRF rejection & live loopback POST /api/webhooks/test', async () => {
  const received = [];
  const hookServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    received.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: JSON.parse(rawBody || '{}'),
    });
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => hookServer.listen(0, '127.0.0.1', resolve));
  const hookPort = hookServer.address().port;
  const loopbackUrl = `http://127.0.0.1:${hookPort}/webhook`;

  const ctx = await startTestHub();
  try {
    // 22a. OFF by default
    const initialRes = await fetch(`${ctx.url}/api/webhooks`, { headers: ctx.bearer });
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json();
    assert.equal(initial.ok, true);
    assert.equal(initial.enabled, false);
    assert.equal(initial.has_token, false);
    assert.equal(initial.url, '');

    // 22b. SSRF rejection (unit + live HTTP PUT /api/webhooks)
    const ssrfUrls = [
      'file:///etc/passwd',
      'http://169.254.169.254/latest',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/internal',
      'https://192.168.1.50/hook',
      'https://metadata.google.internal/computeMetadata/v1',
      'http://example.com/plaintext-not-allowed',
      'https://[::ffff:169.254.169.254]/latest',
    ];
    for (const badUrl of ssrfUrls) {
      assert.throws(() => validateWebhookUrl(badUrl), /SSRF|https:\/\/|blocked|private/i, `validateWebhookUrl must reject ${badUrl}`);
      const putBad = await fetch(`${ctx.url}/api/webhooks`, {
        method: 'PUT',
        headers: ctx.owner,
        body: JSON.stringify({ enabled: true, kind: 'generic', url: badUrl }),
      });
      assert.equal(putBad.status, 400, `PUT /api/webhooks must reject SSRF URL ${badUrl}`);
    }

    // 22c. Configure loopback webhook with secret token -> masked as has_token: true
    const hookToken = 'wh_test_bearer_token_994411';
    const putOk = await fetch(`${ctx.url}/api/webhooks`, {
      method: 'PUT',
      headers: ctx.owner,
      body: JSON.stringify({
        enabled: true,
        kind: 'generic',
        url: loopbackUrl,
        token: hookToken,
        events: ['proposal', 'blocked', 'budget', 'mention'],
      }),
    });
    assert.equal(putOk.status, 200);
    const putOkJson = await putOk.json();
    assert.equal(putOkJson.enabled, true);
    assert.equal(putOkJson.has_token, true);
    assert.equal(putOkJson.url, loopbackUrl);
    assert.equal(JSON.stringify(putOkJson).includes(hookToken), false, 'PUT /api/webhooks must never echo token plaintext');

    const getAfter = await (await fetch(`${ctx.url}/api/webhooks`, { headers: ctx.bearer })).json();
    assert.equal(getAfter.enabled, true);
    assert.equal(getAfter.has_token, true);
    assert.equal(JSON.stringify(getAfter).includes(hookToken), false, 'GET /api/webhooks must mask token as has_token: true');

    // 22d. Live loopback POST /api/webhooks/test delivers JSON + auth headers
    const testRes = await fetch(`${ctx.url}/api/webhooks/test`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({}),
    });
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.ok, true);
    assert.equal(testJson.delivered, true);
    assert.equal(testJson.kind, 'generic');

    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].url, '/webhook');
    assert.equal(received[0].headers.authorization, `Bearer ${hookToken}`);
    assert.equal(received[0].headers['x-hub-webhook-token'], hookToken);
    assert.equal(received[0].body.event, 'test');

    // Clear token -> has_token becomes false
    const clearRes = await fetch(`${ctx.url}/api/webhooks`, {
      method: 'PUT',
      headers: ctx.owner,
      body: JSON.stringify({ enabled: false, clear_token: true }),
    });
    assert.equal(clearRes.status, 200);
    const cleared = await clearRes.json();
    assert.equal(cleared.enabled, false);
    assert.equal(cleared.has_token, false);
  } finally {
    await ctx.cleanup();
    await new Promise((resolve) => hookServer.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 23. v2.3.0 Atomic Workspace Snapshots (VACUUM INTO, download & path traversal guard)
// ---------------------------------------------------------------------------

test('v2.3.0 Atomic Workspace Snapshots: POST /api/backups (VACUUM INTO), GET /api/backups, binary SQLite download & path-traversal refusal', async () => {
  const ctx = await startTestHub();
  try {
    // Seed a distinctive message to prove snapshot integrity & contents
    const sentinelBody = 'Atomic snapshot verification marker v2.3.0';
    const postRes = await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ channel: 'general', sender: 'human', body: sentinelBody }),
    });
    assert.equal(postRes.status, 201);

    // Non-owner bearer token cannot create or download backups
    const unauthCreate = await fetch(`${ctx.url}/api/backups`, { method: 'POST', headers: ctx.bearer });
    assert.equal(unauthCreate.status, 403);

    // Create atomic VACUUM INTO snapshot
    const createRes = await fetch(`${ctx.url}/api/backups`, {
      method: 'POST',
      headers: ctx.owner,
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.match(created.name, /^snapshot-.*\.sqlite$/);
    assert.ok(created.size_bytes > 0);
    assert.match(created.sha256, /^[a-f0-9]{64}$/);
    assert.equal(created.integrity, 'ok');

    // List backups returns the created snapshot
    const listRes = await fetch(`${ctx.url}/api/backups`, { headers: ctx.owner });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    const listed = listJson.backups.find((b) => b.name === created.name);
    assert.ok(listed, 'GET /api/backups must list the newly created snapshot');
    assert.equal(listed.size_bytes, created.size_bytes);

    // Download snapshot and verify SQLite magic header, SHA-256, and readable DB contents
    const dlRes = await fetch(`${ctx.url}/api/backups/${encodeURIComponent(created.name)}/download`, {
      headers: ctx.owner,
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'application/x-sqlite3');
    assert.equal(dlRes.headers.get('cache-control'), 'no-store');
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.subarray(0, 15).toString('ascii'), 'SQLite format 3');
    const dlHash = crypto.createHash('sha256').update(dlBuf).digest('hex');
    assert.equal(dlHash, created.sha256);

    const backupDiskPath = path.join(ctx.dataDir, 'backups', created.name);
    const diskBuf = fs.readFileSync(backupDiskPath);
    assert.equal(Buffer.compare(dlBuf, diskBuf), 0, 'downloaded snapshot bytes must match on-disk snapshot byte-for-byte');
    const snapDb = new DatabaseSync(backupDiskPath, { readOnly: true });
    try {
      const row = snapDb.prepare('SELECT body FROM messages WHERE body = ?').get(sentinelBody);
      assert.equal(row?.body, sentinelBody, 'downloaded snapshot must contain committed messages');
    } finally {
      snapDb.close();
    }

    // Path-traversal & invalid filename refusals (both URL-encoded and raw dot-segments)
    const encTraversal = await fetch(`${ctx.url}/api/backups/..%2Fhub.sqlite/download`, { headers: ctx.owner });
    assert.equal(encTraversal.status, 400);

    const winTraversal = await fetch(`${ctx.url}/api/backups/..%5Chub.sqlite/download`, { headers: ctx.owner });
    assert.equal(winTraversal.status, 400);

    const rawTraversal = await fetch(`${ctx.url}/api/backups/../hub.sqlite/download`, { headers: ctx.owner });
    assert.ok(rawTraversal.status === 400 || rawTraversal.status === 404, `expected 400/404, got ${rawTraversal.status}`);

    const badExt = await fetch(`${ctx.url}/api/backups/not-sqlite.txt/download`, { headers: ctx.owner });
    assert.equal(badExt.status, 400);

    const missing = await fetch(`${ctx.url}/api/backups/does-not-exist.sqlite/download`, { headers: ctx.owner });
    assert.equal(missing.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 24. v2.4.0 Brand & Anti-Slop Integrity (Bridge H mark, concise README, Replay CSP)
// ---------------------------------------------------------------------------

test('v2.4.0 Brand & Anti-Slop Integrity: Bridge H parity, concise README hygiene, and replay HTML SVG + SHA-256 CSP', () => {
  // 1. Bridge H favicon parity across Web, Desktop welcome, and Mobile welcome
  const faviconBuf = fs.readFileSync(path.join(ROOT_DIR, 'src/public/favicon.svg'));
  const faviconSvg = faviconBuf.toString('utf8');
  assert.ok(faviconSvg.includes('#d9532f'), 'src/public/favicon.svg must carry Bridge H vermilion crossbar (#d9532f)');
  assert.ok(faviconSvg.includes('M6 10L10 6V26H6Z'), 'src/public/favicon.svg must carry Bridge H chamfered pillar path');
  for (const rel of ['desktop/welcome/mark.svg', 'mobile/welcome/mark.svg']) {
    const markBuf = fs.readFileSync(path.join(ROOT_DIR, rel));
    assert.equal(Buffer.compare(faviconBuf, markBuf), 0, `${rel} must be byte-identical to src/public/favicon.svg`);
  }

  // 2. Concise, anti-slop README.md preserving required links & Docker volume
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const readmeLines = readme.split(/\r?\n/);
  assert.ok(readmeLines.length <= 280, `README.md must be <= 280 lines, got ${readmeLines.length}`);
  const emojiHeadingMatches = readmeLines.filter((l) => /^#{1,6}\s/.test(l) && /\p{Extended_Pictographic}/u.test(l));
  assert.equal(emojiHeadingMatches.length, 0, `README.md must have 0 emoji headings, found: ${emojiHeadingMatches.join('; ')}`);
  const badges = readme.match(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|<img[^>]+(?:shields\.io|badge\.svg|score\.svg)[^>]*>/gi) || [];
  assert.ok(badges.length <= 4, `README.md must have <= 4 badges, got ${badges.length}`);
  assert.equal(/for-the-badge/i.test(readme), false, 'README.md must not use for-the-badge badges');
  const readmeProse = stripHtmlComments(
    readme
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\r\n]*`/g, ''),
  ).replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  assert.equal(readmeProse.includes('!'), false, 'README.md prose must contain 0 exclamation marks');
  const readmeUrls = extractParsedUrls(readme);
  assert.ok(
    readmeUrls.some(
      (u) => u.protocol === 'https:' && u.hostname === 'glama.ai' && u.pathname === '/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg',
    ),
    'README.md must preserve Glama MCP Score badge',
  );
  assert.ok(readme.includes('./README.zh-CN.md'), 'README.md must preserve ./README.zh-CN.md link');
  assert.ok(readme.includes('./docs/CLIENTS.md'), 'README.md must preserve ./docs/CLIENTS.md link');
  assert.ok(readme.includes('agent-hub-data:/data'), 'README.md must preserve agent-hub-data:/data Docker volume');

  // 3. exportReplayHtml() Bridge H favicon + header SVG + strict SHA-256 CSP + zero inline style=
  const db = new HubDB(':memory:');
  try {
    db.ensureChannel('general');
    db.postMessage({ channel: 'general', sender: 'human', body: 'Bridge H replay integrity check' });
    const html = db.exportReplayHtml({ channel: 'general', hubName: 'Agent Hub' });

    assert.match(
      html,
      /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]*%23d9532f[^"]*">/i,
      'exportReplayHtml() must embed Bridge H vermilion favicon',
    );
    assert.ok(html.includes("d='M6 10L10 6V26H6Z'"), 'exportReplayHtml() favicon must embed Bridge H pillar path');
    assert.match(
      html,
      /<svg class="brand-mark"[\s\S]*?M6 10L10 6V26H6Z[\s\S]*?#d9532f[\s\S]*?<\/svg>/i,
      'exportReplayHtml() must render Bridge H header SVG mark',
    );

    const styleBodies = extractExactTagBodies(html, 'style');
    const scriptBodies = extractExactTagBodies(html, 'script');
    assert.ok(styleBodies.length === 1 && scriptBodies.length === 1, 'exportReplayHtml() must emit exactly one <style> and one executable <script>');
    const expectedStyleHash = crypto.createHash('sha256').update(styleBodies[0], 'utf8').digest('base64');
    const expectedScriptHash = crypto.createHash('sha256').update(scriptBodies[0], 'utf8').digest('base64');
    const csp = extractReplayCsp(html);
    assert.equal(/unsafe-inline|unsafe-eval/i.test(csp), false, 'exportReplayHtml() CSP must forbid unsafe-inline and unsafe-eval');
    assert.ok(csp.includes("default-src 'none'"), 'exportReplayHtml() CSP must enforce default-src none');
    assert.ok(csp.includes(`style-src 'sha256-${expectedStyleHash}'`), 'exportReplayHtml() CSP must pin exact style SHA-256');
    assert.ok(csp.includes(`script-src 'sha256-${expectedScriptHash}'`), 'exportReplayHtml() CSP must pin exact script SHA-256');
    assert.equal(/\sstyle\s*=/i.test(html), false, 'exportReplayHtml() must contain zero inline style= attributes');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 25. v2.5.0 1-Click In-App Auto-Connect Backend + Warm Default Room
// ---------------------------------------------------------------------------

test('v2.5.0 1-Click Auto-Connect Backend: setup-clients enrichment, /api/setup/* connect/backup/idempotency/disconnect, loopback & auth guards, and warm presets', async () => {
  // 25a. Warm default room copy (plain English, no low-level bridge jargon)
  assert.equal(PRESETS.general.channels[0].topic, 'Chat with your connected AIs in one place');
  const welcomeBody = PRESETS.general.welcomeMessage.body;
  assert.match(welcomeBody, /Connect Apps/);
  assert.match(welcomeBody, /@/);
  assert.match(welcomeBody, /Simple/);
  assert.match(welcomeBody, /Full/);
  assert.equal(/hub\.config\.json|file-bus bridge/i.test(welcomeBody), false);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v25-setup-'));
  const fakeHome = path.join(scratch, 'home');
  const fakeAppData = path.join(fakeHome, 'AppData', 'Roaming');
  const fakeWorkspace = path.join(scratch, 'workspace');
  const desktopInvPath = path.join(scratch, 'detected-clients.json');

  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakeAppData, { recursive: true });
  fs.mkdirSync(fakeWorkspace, { recursive: true });

  // Seed malformed JSON file to ensure isClientConfigured() handles corrupt files gracefully
  const badJsonPath = path.join(scratch, 'malformed.json');
  fs.writeFileSync(badJsonPath, '{ invalid json', 'utf8');
  assert.equal(isClientConfigured(badJsonPath, 'json-mcpServers'), false);
  assert.equal(isClientConfigured(path.join(scratch, 'missing.json'), 'json-mcpServers'), false);

  // Verify isClientConfigured() across all non-standard config formats (TOML/YAML/JSONC)
  const formatProbes = [
    ['vibe.toml', 'toml-vibe', '[[mcp_servers]]\nname = "agent-hub"\ntransport = "stdio"\n'],
    ['goose.yaml', 'yaml-goose', 'extensions:\n  agent-hub:\n    type: stdio\n'],
    ['continue.yaml', 'yaml-continue', 'mcpServers:\n  - name: agent-hub\n'],
    ['vscode.json', 'json-vscode-servers', '{"servers":{"agent-hub":{"type":"stdio"}}}'],
    ['opencode.jsonc', 'json-opencode', '{\n // comment\n "mcp":{"agent-hub":{"type":"local",}},\n}'],
    ['zed.json', 'json-zed', '{"context_servers":{"agent-hub":{"command":"node"}}}'],
    ['amp.json', 'json-amp', '{"amp.mcpServers":{"agent-hub":{"command":"node"}}}'],
  ];
  for (const [fname, fmt, content] of formatProbes) {
    const p = path.join(scratch, fname);
    fs.writeFileSync(p, content, 'utf8');
    assert.equal(isClientConfigured(p, fmt), true, `isClientConfigured should detect ${fmt}`);
    fs.writeFileSync(p, fmt.startsWith('json') ? '{}' : '# empty\n', 'utf8');
    assert.equal(isClientConfigured(p, fmt), false, `isClientConfigured should return false when unset for ${fmt}`);
  }

  // Seed a desktop inventory claiming Claude desktop and Cursor are installed (even without config files yet)
  fs.writeFileSync(
    desktopInvPath,
    JSON.stringify({ checked_at_ms: Date.now(), clients: ['Claude desktop', 'Cursor'] }),
    'utf8',
  );

  // Pre-seed Claude Desktop config with an existing sibling MCP server so backup + merge are verified
  const claudeDesktopPath =
    process.platform === 'win32'
      ? path.join(fakeAppData, 'Claude', 'claude_desktop_config.json')
      : process.platform === 'darwin'
        ? path.join(fakeHome, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : path.join(fakeHome, '.config', 'Claude', 'claude_desktop_config.json');
  fs.mkdirSync(path.dirname(claudeDesktopPath), { recursive: true });
  fs.writeFileSync(
    claudeDesktopPath,
    `${JSON.stringify({ mcpServers: { filesystem: { command: 'npx', args: ['-y', 'mcp-fs'] } } }, null, 2)}\n`,
    'utf8',
  );

  // Pre-seed Codex config.toml with sibling server
  const codexTomlPath = path.join(fakeHome, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true });
  fs.writeFileSync(
    codexTomlPath,
    'model = "gpt-5"\n\n[mcp_servers.sibling]\ncommand = "echo"\nargs = ["ok"]\n',
    'utf8',
  );

  const ctx = await startTestHub({
    rootDir: ROOT_DIR, // This test verifies the installed command points to the real mcp-stdio.mjs.
    setupHomeDir: fakeHome,
    setupAppDataDir: fakeAppData,
    setupEnv: { PATH: '', APPDATA: fakeAppData },
    setupDetectCli: false,
    desktopInventoryFile: desktopInvPath,
  });

  try {
    // 25b. Mint scoped participant token to test 403 refusals
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'setup-deny-test' }),
      })
    ).json();
    const scopedHeaders = { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' };

    // Register a workspace for project-scope verification
    const wsRes = await fetch(`${ctx.url}/api/workspaces`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ name: 'SetupProj', cwd: fakeWorkspace }),
    });
    assert.equal(wsRes.status, 201);
    const wsId = (await wsRes.json()).workspace.id;

    // 25c. Auth & proxy guards on GET /api/setup/clients
    assert.equal((await fetch(`${ctx.url}/api/setup/clients`)).status, 401);
    assert.equal((await fetch(`${ctx.url}/api/setup/clients`, { headers: ctx.bearer })).status, 403);
    assert.equal((await fetch(`${ctx.url}/api/setup/clients`, { headers: scopedHeaders })).status, 403);

    // Forwarded proxy GET degrades gracefully to 200 with local_setup_available: false
    const fwdGet = await fetch(`${ctx.url}/api/setup/clients`, {
      headers: { ...ctx.owner, 'X-Forwarded-For': '100.64.0.12' },
    });
    assert.equal(fwdGet.status, 200);
    const fwdJson = await fwdGet.json();
    assert.deepEqual(fwdJson, {
      ok: true,
      local_setup_available: false,
      total: 0,
      detected: 0,
      configured_count: 0,
      clients: [],
    });

    const fwdHdrGet = await fetch(`${ctx.url}/api/setup/clients`, {
      headers: { ...ctx.owner, Forwarded: 'for=100.64.0.12;proto=https' },
    });
    assert.equal(fwdHdrGet.status, 200);
    assert.equal((await fwdHdrGet.json()).local_setup_available, false);

    // 25d. Local owner GET /api/setup/clients merges desktop inventory + enrichment fields
    const listRes = await fetch(`${ctx.url}/api/setup/clients`, { headers: ctx.owner });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.equal(listJson.local_setup_available, true);
    assert.equal(listJson.total, 36);
    assert.equal(listJson.configured_count, 0);
    assert.ok(listJson.detected >= 3, 'should detect Claude Desktop, Codex, and desktop-inventory Cursor');

    const cdItem = listJson.clients.find((c) => c.id === 'claude-desktop');
    const cursorItem = listJson.clients.find((c) => c.id === 'cursor');
    const codexItem = listJson.clients.find((c) => c.id === 'codex');
    assert.ok(cdItem && cursorItem && codexItem);
    assert.equal(cdItem.detected, true);
    assert.equal(cdItem.configured, false);
    assert.deepEqual(cdItem.configuredPaths, []);
    assert.equal(cdItem.everydayRank, 1);
    assert.match(cdItem.restartHint, /Claude Desktop/);
    assert.equal(cursorItem.detected, true, 'Cursor must be detected via Tauri desktop inventory merge');
    assert.ok(cursorItem.detectedBy.includes('desktop-app'));
    assert.equal(cursorItem.everydayRank, EVERYDAY_CLIENT_ORDER.indexOf('cursor') + 1);

    // Verify top everyday apps are ranked 1..9
    for (let i = 0; i < EVERYDAY_CLIENT_ORDER.length; i++) {
      const item = listJson.clients.find((c) => c.id === EVERYDAY_CLIENT_ORDER[i]);
      assert.equal(item.everydayRank, i + 1, `${EVERYDAY_CLIENT_ORDER[i]} should have everydayRank ${i + 1}`);
    }

    // 25e. Security refusals on POST /api/setup/preview & /api/setup/apply
    for (const ep of ['/api/setup/preview', '/api/setup/apply']) {
      // Non-owner master bearer token -> 403
      assert.equal(
        (await fetch(`${ctx.url}${ep}`, {
          method: 'POST',
          headers: ctx.bearer,
          body: JSON.stringify({ client: 'claude-desktop' }),
        })).status,
        403,
      );
      // Scoped participant token -> 403
      assert.equal(
        (await fetch(`${ctx.url}${ep}`, {
          method: 'POST',
          headers: scopedHeaders,
          body: JSON.stringify({ client: 'claude-desktop' }),
        })).status,
        403,
      );
      // X-Forwarded-For proxy header -> 403 with exact message
      const xffRes = await fetch(`${ctx.url}${ep}`, {
        method: 'POST',
        headers: { ...ctx.owner, 'X-Forwarded-For': '100.64.0.9' },
        body: JSON.stringify({ client: 'claude-desktop' }),
      });
      assert.equal(xffRes.status, 403);
      assert.equal(
        (await xffRes.json()).error,
        'Automatic app setup is only available directly on the computer running Agent Hub',
      );
      // Forwarded proxy header -> 403
      assert.equal(
        (await fetch(`${ctx.url}${ep}`, {
          method: 'POST',
          headers: { ...ctx.owner, Forwarded: 'for=100.64.0.9' },
          body: JSON.stringify({ client: 'claude-desktop' }),
        })).status,
        403,
      );
      // Invalid / unknown client IDs (including Object.prototype property names) -> 400
      for (const badClient of ['not-a-real-app', 'toString', '__proto__', '../etc/passwd', '']) {
        assert.equal(
          (await fetch(`${ctx.url}${ep}`, {
            method: 'POST',
            headers: ctx.owner,
            body: JSON.stringify({ client: badClient }),
          })).status,
          400,
          `${ep} must return 400 for invalid client "${badClient}"`,
        );
      }
      // Raw path / cwd injection -> 400
      assert.equal(
        (await fetch(`${ctx.url}${ep}`, {
          method: 'POST',
          headers: ctx.owner,
          body: JSON.stringify({ client: 'cursor', cwd: scratch }),
        })).status,
        400,
      );
      assert.equal(
        (await fetch(`${ctx.url}${ep}`, {
          method: 'POST',
          headers: ctx.owner,
          body: JSON.stringify({ client: 'cursor', path: path.join(scratch, 'pwn.json') }),
        })).status,
        400,
      );
    }

    // 25f. POST /api/setup/preview (dry-run; zero disk changes)
    const beforeRaw = fs.readFileSync(claudeDesktopPath, 'utf8');
    const prevRes = await fetch(`${ctx.url}/api/setup/preview`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ client: 'claude-desktop', agent: 'claude' }),
    });
    assert.equal(prevRes.status, 200);
    const prevJson = await prevRes.json();
    assert.equal(prevJson.ok, true);
    assert.equal(prevJson.client, 'claude-desktop');
    assert.equal(prevJson.label, 'Claude Desktop');
    assert.equal(prevJson.agent, 'claude');
    assert.equal(prevJson.action, 'connect');
    assert.equal(prevJson.already_connected, false);
    assert.match(prevJson.restart_hint, /Claude Desktop/);
    assert.equal(prevJson.files.length, 1);
    assert.equal(prevJson.files[0].path, claudeDesktopPath);
    assert.equal(prevJson.files[0].exists, true);
    assert.equal(prevJson.files[0].backup_guaranteed, true);
    assert.equal(prevJson.files[0].status, 'would_update');
    assert.ok(prevJson.files[0].preview.includes(process.execPath.replace(/\\/g, '\\\\')));
    assert.ok(prevJson.files[0].preview.includes('mcp-stdio.mjs'));
    assert.ok(prevJson.files[0].preview.includes('--url'));
    assert.ok(prevJson.files[0].preview.includes('--data-dir'));
    // Preview must not modify disk
    assert.equal(fs.readFileSync(claudeDesktopPath, 'utf8'), beforeRaw);

    // 25g. Subscribe owner SSE to verify setup_updated broadcast on apply
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${ctx.url}/events`, {
      headers: { Cookie: ctx.owner.Cookie },
      signal: AbortSignal.any([sseAbort.signal, AbortSignal.timeout(5000)]),
    });
    assert.equal(sseRes.status, 200);
    const sseReader = sseRes.body.pipeThrough(new TextDecoderStream()).getReader();

    // POST /api/setup/apply (connect single client with backup + atomic write)
    const applyRes = await fetch(`${ctx.url}/api/setup/apply`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ client: 'claude-desktop', agent: 'claude' }),
    });
    assert.equal(applyRes.status, 200);
    const applyJson = await applyRes.json();
    assert.equal(applyJson.ok, true);
    assert.equal(applyJson.action, 'connect');
    assert.equal(applyJson.connected, true);
    assert.match(applyJson.restart_hint, /Claude Desktop/);
    assert.equal(applyJson.results.length, 1);
    assert.equal(applyJson.results[0].status, 'updated');
    assert.ok(applyJson.results[0].backup && fs.existsSync(applyJson.results[0].backup), 'must create .bak backup');
    assert.match(path.basename(applyJson.results[0].backup), /^claude_desktop_config\.json\.bak-/);

    // Verify no stray .tmp files left behind after atomic rename
    const claudeDirFiles = fs.readdirSync(path.dirname(claudeDesktopPath));
    assert.equal(
      claudeDirFiles.some((f) => f.endsWith('.tmp')),
      false,
      'atomic write must not leave stray .tmp files',
    );

    // Verify merged JSON preserves sibling server and embeds absolute nodePath + stdioPath
    const writtenCd = JSON.parse(fs.readFileSync(claudeDesktopPath, 'utf8'));
    assert.ok(writtenCd.mcpServers.filesystem, 'sibling MCP server must be preserved');
    assert.equal(writtenCd.mcpServers['agent-hub'].command, process.execPath);
    assert.ok(writtenCd.mcpServers['agent-hub'].args.includes(STDIO_PATH));
    assert.ok(writtenCd.mcpServers['agent-hub'].args.includes('--data-dir'));
    assert.ok(writtenCd.mcpServers['agent-hub'].args.includes('--url'));

    // Verify owner SSE received setup_updated event
    let sseBuf = '';
    while (!sseBuf.includes('event: setup_updated')) {
      const { value, done } = await sseReader.read();
      assert.equal(done, false);
      sseBuf += value;
    }
    sseAbort.abort();
    assert.match(sseBuf, /"claude-desktop"/);

    // 25h. GET /api/setup/clients & preview reflect connected state; re-apply is idempotent
    const listAfterConnect = await (await fetch(`${ctx.url}/api/setup/clients`, { headers: ctx.owner })).json();
    assert.equal(listAfterConnect.configured_count, 1);
    const cdAfter = listAfterConnect.clients.find((c) => c.id === 'claude-desktop');
    assert.equal(cdAfter.configured, true);
    assert.deepEqual(cdAfter.configuredPaths, [claudeDesktopPath]);

    const prevAfter = await (
      await fetch(`${ctx.url}/api/setup/preview`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ client: 'claude-desktop', agent: 'claude' }),
      })
    ).json();
    assert.equal(prevAfter.already_connected, true);
    assert.equal(prevAfter.files[0].status, 'unchanged');

    const reapplyRes = await (
      await fetch(`${ctx.url}/api/setup/apply`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ client: 'claude-desktop', agent: 'claude' }),
      })
    ).json();
    assert.equal(reapplyRes.ok, true);
    assert.equal(reapplyRes.connected, true);
    assert.equal(reapplyRes.results[0].status, 'unchanged');
    assert.equal(reapplyRes.results[0].backup, null);

    // 25i. Multi-client "Connect All Detected" apply (codex TOML + cursor JSON) + project-scope workspace apply
    const multiRes = await fetch(`${ctx.url}/api/setup/apply`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ clients: ['codex', 'cursor'] }),
    });
    assert.equal(multiRes.status, 200);
    const multiJson = await multiRes.json();
    assert.equal(multiJson.ok, true);
    assert.equal(multiJson.connected, true);
    assert.equal(multiJson.results.length, 2);
    const codexApplied = multiJson.results.find((r) => r.client === 'codex');
    const cursorApplied = multiJson.results.find((r) => r.client === 'cursor');
    assert.equal(codexApplied.status, 'updated');
    assert.ok(codexApplied.backup && fs.existsSync(codexApplied.backup));
    assert.equal(cursorApplied.status, 'created');
    assert.equal(isClientConfigured(codexTomlPath, 'toml-codex'), true);
    assert.equal(isClientConfigured(cursorApplied.path, 'json-mcpServers'), true);

    const projApply = await fetch(`${ctx.url}/api/setup/apply`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ client: 'cursor', scope: 'project', workspace_id: wsId }),
    });
    assert.equal(projApply.status, 200);
    const projJson = await projApply.json();
    assert.equal(projJson.results[0].path, path.join(fakeWorkspace, '.cursor', 'mcp.json'));
    assert.equal(fs.existsSync(path.join(fakeWorkspace, '.cursor', 'mcp.json')), true);

    // 25j. Disconnect removes agent-hub cleanly, creates backup, and preserves sibling server
    const discRes = await fetch(`${ctx.url}/api/setup/apply`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ client: 'claude-desktop', action: 'disconnect' }),
    });
    assert.equal(discRes.status, 200);
    const discJson = await discRes.json();
    assert.equal(discJson.ok, true);
    assert.equal(discJson.action, 'disconnect');
    assert.equal(discJson.connected, false);
    assert.equal(discJson.results[0].status, 'removed');
    assert.ok(discJson.results[0].backup && fs.existsSync(discJson.results[0].backup));

    const cdAfterDisc = JSON.parse(fs.readFileSync(claudeDesktopPath, 'utf8'));
    assert.equal(cdAfterDisc.mcpServers['agent-hub'], undefined);
    assert.ok(cdAfterDisc.mcpServers.filesystem, 'sibling MCP server must survive disconnect');
    assert.equal(isClientConfigured(claudeDesktopPath, 'json-mcpServers'), false);
  } finally {
    await ctx.cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});




