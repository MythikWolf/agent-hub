import {
  api,
  approveRelay,
  clickBrowserPreview,
  closeBrowserPreview,
  copyToClipboard,
  createInvite,
  decideComputerApproval,
  dismissOnboarding,
  dropRelay,
  getBrowserConsole,
  getBrowserScreenshot,
  getBrowserStatus,
  getComputerApprovals,
  getComputerAudit,
  getComputerUseStatus,
  getGitDiff,
  getGitHubIssues,
  getGitHubPrs,
  getGitStatus,
  getNeedsYou,
  getOnboardingStatus,
  getPendingRelays,
  getPrFeedback,
  getProjectConfig,
  getRemoteAccess,
  getUsageWindows,
  getWorkspaceRepos,
  handoffAgentRun,
  initProjectConfig,
  inspectBrowserAt,
  listInvites,
  onboardingConnectAll,
  openBrowserPreview,
  resumeHopCeiling,
  revokeInvite,
  runClaimInWorktree,
  sendBrowserToChat,
  sendPrFeedback,
  setChannelRelayMode,
  setUnauthorizedHandler,
  showToast,
  startIssueWorktree,
  toggleComputerUse,
  typeBrowserPreview,
  updateRemoteOrigins,
} from './api.js';
import {
  USER_PROFILE_LIMIT,
  WORKSPACE_MEMORY_LIMIT,
  renderAutomationsView,
  renderMemoryProfileEditor,
} from './automations-ui.js';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './chat-images.js';
import { buildBoardModel, renderBoardView } from './board.js';
import { bindChannelMenu } from './channel-menu.js';
import { openFeedback } from './feedback.js';
import { prReviewMessage } from './pr-review.js';
import { renderDiffDrawer, renderProjectScriptsBar } from './diff-drawer.js';
import { bindSwarmGraphEvents, renderSwarmGraph } from './graph.js';
import { hydrateIcons, iconSvg } from './icons.js';
import { bindStudio } from './studio.js';
import { createThreadLibrary } from './thread-library.js';
import { bindGitChanges } from './git-changes.js';
import { openAnswerReview, reviewAnswers } from './answer-review.js';
import { renderAttentionStrip, renderMcpInspector } from './inspector.js';
import { createKeyRegistry, formatKeyCombo } from './keys.js';
import {
  renderDetectedClients,
  renderKitchenBar,
  renderKitchenInspector,
  renderSetupDetectedBar,
  resolveActiveChef,
  setDiffCommentHandler,
} from './kitchen.js';
import { escHtml } from './markdown.js';
import {
  isDesktopNotifyEnabled,
  sendDesktopNotification,
  toggleDesktopNotifications,
} from './notifications.js';
import {
  buildAboutDiagnosticsMarkdown,
  formatUptime,
  renderConnectionsSettingsTab,
  renderDataSettingsTab,
  renderSafetySettingsTab,
  renderSettingsNav,
  renderToolsSettingsTab,
  renderWebhooksSettingsTab,
} from './settings.js';
import { matchSlashCommands, parseSlashCommand } from './slash.js';
import { isSoundEnabled, playCue, setSoundEnabled } from './sound.js';
import {
  buildSendOutputPrompt,
  loadTerminalHistory,
  pushTerminalHistory,
  renderAnsiChunks,
  renderTerminalDrawer,
} from './terminal-drawer.js';
import {
  CONNECT_APPS,
  EVERYDAY_STARTERS,
  PLAYBOOK_TEMPLATES,
  SOUL_PROFILE_LIMIT,
  buildChannelPinMenuItem,
  buildConnectSnippet,
  buildPromptLinkUrl,
  combineQueuedPrompts,
  computeMessageWakeState,
  computeRoomRosterBuckets,
  defaultConnectHandle,
  filterConnectApps,
  findThreadMatches,
  formatCompactSpend,
  formatRelativeTime,
  formatSoulCharBudget,
  isGeneralChannel,
  loadPinnedChannels,
  parseHandoffSlashCommand,
  parsePromptLinkQuery,
  renderBrowserInspectorPane,
  renderChannelList,
  renderClaimsList,
  renderCompareDeck,
  renderConnectAppGrid,
  renderConnectCategories,
  renderConnectDetails,
  renderFindingsList,
  renderInlineRelayCards,
  renderLedgerHandoffsList,
  renderLedgerMemoryList,
  renderLedgerSecretsList,
  renderMessageFeed,
  renderMessageHtml,
  renderMessageWakeStrip,
  renderMissionCard,
  renderNeedsYouDrawer,
  renderOnboardingWizard,
  renderPlaybookCards,
  renderPromptQueueStrip,
  renderRosterList,
  renderScopedTokensList,
  renderScopesKanban,
  renderSoulProfileEditor,
  renderSpendBreakdown,
  renderWorktreesList,
  savePinnedChannels,
  stripMarkdownForSpeech,
} from './views.js';
import {
  attachRunnerSSE,
  compactAgentSession,
  getNextBlockedTarget,
  initRunners,
  interruptManagedAgent,
  jumpToApprovalById,
  managedAgentStates,
  openAgentsModal,
  patchManagedAgent,
  removeQueuedTurn,
  renderLiveRuns,
  renderRoomIndicators,
  reorderAgentQueue,
  resetManagedAgent,
  retryFailedRun,
  runnerSnapshot,
  setChannelOverrides,
  togglePauseRunners,
  updateQueuedTurn,
} from './runners.js';
import { describeParticipant, renderNotifyBar, resolveRecipients } from './recipients.js';
import {
  WORKSPACE_MODE_STORAGE_KEY,
  buildBlindCrosscheckPrompt,
  computeTextareaRows,
  extractWakeableMentions,
  findFirstUnreadSeq,
  findLastEditableSeq,
  formatWindowTitle,
  getAgentChannelMembership,
  getBlindRound,
  getChannelDraft,
  getCompareTargets,
  getLastRead,
  isChannelMuted,
  isAgentInChannelRoom,
  isDesktopShell,
  loadActiveWorkspace,
  loadDrafts,
  loadLastRead,
  loadMutedChannels,
  loadRightPanelWidth,
  loadWorkspaceMode,
  mergeBlindRoundIntoMessages,
  messageMentionsActor,
  normalizeChannelRoster,
  parseSeqJumpQuery,
  saveActiveWorkspace,
  saveChannelDraft,
  saveLastRead,
  saveRightPanelWidth,
  saveSplitMode,
  saveWorkspaceMode,
  toggleMutedChannel,
} from './ux.js';

const $ = (id) => document.getElementById(id);

const state = {
  view: 'chat',
  workspaceId: loadActiveWorkspace(window.localStorage, 'default'),
  workspaces: [{ id: 'default', name: 'Default Workspace', cwd: '', description: '' }],
  channel: 'general',
  kindFilter: 'all',
  pinnedOnly: false,
  mentionsOnly: false,
  search: '',
  drafts: loadDrafts(window.localStorage),
  lastReadByChannel: loadLastRead(window.localStorage),
  mutedChannels: loadMutedChannels(window.localStorage),
  unreadDividerSeq: null,
  publicConfig: {
    hubName: 'Agent Hub',
    preset: 'general',
    labels: {},
    defaultHuman: 'human',
    bridgeEnabled: false,
    rootDir: '',
    baseUrl: window.location.origin,
  },
  channels: [],
  agents: [],
  projects: [],
  messages: [],
  recentAuthors: new Map(),
  hasMoreMessages: false,
  totalMessages: 0,
  latestSeq: 0,
  unreadByChannel: {},
  unreadBelow: 0,
  claims: [],
  claimsViewMode: ['kanban', 'worktrees'].includes(localStorage.getItem('ahub_claims_view'))
    ? localStorage.getItem('ahub_claims_view')
    : 'list',
  worktrees: [],
  worktreesIsGit: true,
  worktreesRepoRoot: '',
  worktreesLoading: false,
  selectedWorktreeDiffId: null,
  selectedWorktreeDiff: null,
  worktreeConflict: null,
  kanbanReleasedExpanded: false,
  draggingScopeKey: null,
  readyClaimKeys: new Set(),
  findings: [],
  ledgerTab: 'findings',
  ledgerMemory: [],
  ledgerHandoffs: [],
  ledgerSecrets: [],
  revealedSecrets: new Map(),
  usageData: null,
  settingsWebhook: null,
  settingsBackups: null,
  webhookTestResult: null,
  webhookSaving: false,
  webhookTesting: false,
  notifiedEventKeys: new Set(),
  boardMessages: [],
  boardClaims: [],
  boardFindings: [],
  radarFilterAgent: 'all',
  attention: null,
  attentionExpanded: false,
  missionPlaybooksOpen: false,
  mcpTraces: [],
  mcpTraceFilter: { query: '', agent: 'all' },
  diffChips: [],
  selectedChefId: null,
  inspectedAgentId: null,
  inspectedData: { runs: [], memory: [] },
  replyTo: null,
  editingSeq: null,
  threadSeq: null,
  threadData: null,
  currentSender: localStorage.getItem('ahub_sender') || '',
  uiMode: loadWorkspaceMode(window.localStorage, { preset: 'general' }),
  connectClient: 'claude-desktop',
  connectAgent: 'claude',
  connectAgentCustom: false,
  connectCategory: 'popular',
  connectQuery: '',
  connectManualOpen: null,
  setupClientsData: null,
  setupLocalAvailable: true,
  setupPreview: null,
  setupPreviewLoading: false,
  setupApplying: false,
  setupApplyingAll: false,
  setupApplyResult: null,
  setupHooksData: null,
  setupHooksAvailable: true,
  setupHooksBusy: false,
  setupHooksResult: null,
  hooksIncludeAsyncRewake: true,
  reachability: null,
  reachabilityUnavailable: false,
  channelRoster: null,
  channelRosterUnavailable: false,
  channelRosterBusy: false,
  rosterAddSectionOpen: false,
  rosterOfflineSectionOpen: false,
  autoWakePerAgent: {},
  autoWakeConfigLoaded: false,
  autoWakeBusy: false,
  wakeStatusBySeq: new Map(),
  deliveryBySeq: new Map(),
  sseHadDrop: false,
  scopedTokens: [],
  mintedToken: null,
  paletteIdx: 0,
  mentionIdx: 0,
  mentionMatches: [],
  slashMatches: [],
  popupMode: null,
  es: null,
  reconnectTimer: null,
  reconnectDelay: 1200,
  searchDebounce: null,
  aboutInfo: null,
  checkingUpdates: false,
  // v3.0 Harness state
  rightPanelWidth: loadRightPanelWidth(window.localStorage, 296),
  splitMode: 'off',
  splitChannel: '',
  splitMessages: [],
  channelAttention: {},
  channelWorktrees: {},
  planModeByChannel: {},
  gitStatus: null,
  gitDiff: null,
  gitBranches: null,
  gitCheckpoints: [],
  gitPr: null,
  diffOpen: false,
  diffScope: 'unstaged',
  diffViewMode: 'unified',
  diffSelectedFile: '',
  diffFileFilter: '',
  diffSelectedCheckpoint: '',
  diffCommitMsg: '',
  diffPrDrafts: new Map(),
  diffLoading: false,
  diffBusy: '',
  diffError: '',
  terminalOpen: false,
  terminalPresets: [],
  terminalRuns: [],
  terminalActiveRunId: null,
  terminalHistory: loadTerminalHistory(window.localStorage),
  terminalHistIdx: -1,
  fileAttachments: [],
  fileMentionMatches: [],
  skills: [],
  memoryTab: 'notes',
  memoryProfiles: {
    user: { content: '', updatedAt: '', diskPath: '' },
    workspace: { content: '', updatedAt: '', diskPath: '' },
    soul: { content: '', updatedAt: '', diskPath: '', maxChars: SOUL_PROFILE_LIMIT },
  },
  memoryProfileSaving: false,
  automationsTab: 'routines',
  automations: [],
  automationRuns: [],
  automationsShowForm: false,
  skillsShowForm: false,
  automationsLoading: false,
  settingsTelegramBridge: null,
  telegramTestResult: null,
  telegramSaving: false,
  telegramTesting: false,
  editingQueueKey: null,
  lastBlockedId: null,
  offlineGraceTimer: null,
  blindCompose: false,
  // v3.4.0 Needs You, Controlled Relay Gate & GitHub Issues/PRs state
  needsYou: null,
  pendingRelays: [],
  relayDrafts: new Map(),
  needsYouBusy: new Set(),
  githubIssues: null,
  githubPrs: null,
  githubLoading: false,
  githubError: '',
  githubSelectedAgent: '',
  githubCompareAgent: '',
  // v3.5.0 Multiplayer Teammate Invites
  settingsInvites: [],
  createdInvite: null,
  creatingInvite: false,
  inviteError: '',
  // v3.6.0 Remote Access, ChatGPT Connector & Audit Trail
  remoteAccess: null,
  remoteOriginsBusy: false,
  // v3.7.0 Slide-Out Browser Preview, Design Mode & Screenshot Annotator
  browser: {
    open: false,
    loading: false,
    sending: false,
    mode: 'inspect',
    annotateTool: 'pin',
    status: null,
    url: 'http://localhost:3000',
    title: '',
    viewport: { width: 1280, height: 800 },
    screenshotDataUrl: '',
    inspectedElement: null,
    cropDataUrl: '',
    annotations: [],
    consoleEntries: [],
    networkErrors: [],
    note: '',
    targetAgent: '',
    typeSelector: '',
    typeText: '',
    typeClear: true,
    typeSubmit: true,
    error: '',
  },
  // v3.8.0 First-Run Wizard, Voice Dictation, Live Usage Windows & Computer Use
  onboarding: null,
  onboardingConnecting: false,
  onboardingResult: null,
  onboardingIncludeLockGuards: true,
  onboardingAutoChecked: false,
  usageWindows: null,
  computerStatus: null,
  computerBusy: false,
  computerExporting: false,
  computerAuditVerified: null,
  voice: {
    active: false,
    recognition: null,
    interim: '',
  },
  // v3.9.0 Multi-Repo Diff Switcher, Project Config Scripts, Handoff, Visual Replies & Prompt Links
  workspaceRepos: [],
  diffSelectedRepo: '',
  projectConfig: null,
  // v4.0.0 Read Aloud TTS, Find-in-Thread, Pop-Out Mode & Pinned Rooms
  speakingSeq: null,
  speakingUtterance: null,
  findInThread: {
    open: false,
    query: '',
    matches: [],
    activeSeq: null,
    activeIndex: -1,
  },
  isPopoutMode: false,
  requestedInitialChannel: '',
  pinnedChannels: loadPinnedChannels(window.localStorage),
  pinnedGroupOpen: true,
};

const recentlyRevealedBlindIds = new Set();

// ---------------- Theme Management ----------------

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('ahub_theme', next);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', next === 'light' ? '#f5f7fa' : '#0d0e11');
  const iconWrap = $('themeIcon');
  if (iconWrap) iconWrap.innerHTML = iconSvg(next === 'dark' ? 'sun' : 'moon');
  const labelEl = $('themeLabelText');
  if (labelEl) labelEl.textContent = next === 'dark' ? 'Switch to Light' : 'Switch to Dark';
  if (state.findInThread?.open) applyFindInThreadHighlights({ scroll: false });
  if (state.speakingSeq != null) syncReadAloudUI();
}

function initTheme() {
  const saved = localStorage.getItem('ahub_theme');
  if (saved) {
    applyTheme(saved);
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
    applyTheme('light');
  } else {
    applyTheme('dark');
  }
}

function setDesktopRosterVisible(visible, { persist = true } = {}) {
  const show = Boolean(visible);
  $('appShell')?.classList.toggle('roster-collapsed', !show);
  if ($('setShowRoster')) $('setShowRoster').checked = show;
  $('rosterToggleBtn')?.classList.toggle('active-toggle', show && window.innerWidth > 1120);
  if (!persist) return;
  try {
    localStorage.setItem('ahub_roster_collapsed', show ? '0' : '1');
  } catch {
    /* ignore */
  }
}

function initDesktopRosterPref() {
  try {
    const saved = localStorage.getItem('ahub_roster_collapsed');
    setDesktopRosterVisible(saved === null ? state.uiMode === 'full' : saved !== '1', { persist: false });
  } catch {
    setDesktopRosterVisible(state.uiMode === 'full', { persist: false });
  }
}

// ---------------- Workspace Mode (Simple vs. Full) ----------------

function syncLatestSeqDisplays() {
  const badge = $('seqBadge');
  if (badge) badge.textContent = `seq ${state.latestSeq}`;
  const inspSeq = $('inspectorSeqMeta');
  if (inspSeq) inspSeq.textContent = `Latest seq #${state.latestSeq}`;
}

function applyWorkspaceMode(mode, { persist = true, silent = false } = {}) {
  const next = persist
    ? saveWorkspaceMode(window.localStorage, mode)
    : String(mode || '').trim().toLowerCase() === 'full'
      ? 'full'
      : 'simple';
  state.uiMode = next;
  const isSimple = next === 'simple';
  document.documentElement.dataset.uiMode = next;
  initDesktopRosterPref();

  document.querySelectorAll('[data-ui-mode-btn]').forEach((btn) => {
    const active = btn.dataset.uiModeBtn === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const ledgerLabel = isSimple ? 'Notes' : state.publicConfig.labels?.ledgerTab || 'Ledger';
  if ($('ledgerTabLabel')) $('ledgerTabLabel').textContent = ledgerLabel;
  if ($('mobileLedgerTabLabel')) $('mobileLedgerTabLabel').textContent = ledgerLabel;
  if ($('agentsBtnLabel')) $('agentsBtnLabel').textContent = isSimple ? 'AI Assistants' : 'Agents';
  if ($('ledgerFindingsTabLabel')) $('ledgerFindingsTabLabel').textContent = isSimple ? 'Saved Notes' : 'Findings';
  if ($('ledgerMemoryTabLabel')) $('ledgerMemoryTabLabel').textContent = isSimple ? 'AI Memory' : 'Memory';
  if ($('toggleFindingFormLabel')) $('toggleFindingFormLabel').textContent = isSimple ? 'Add Note' : 'Add Entry';

  for (const selId of ['findingStatusFilter', 'findingStatusInput']) {
    const sel = $(selId);
    if (!sel) continue;
    sel.querySelectorAll('option[data-dev-only="1"]').forEach((opt) => {
      opt.hidden = isSimple;
      opt.disabled = isSimple;
    });
    if (isSimple && ['submitted', 'known_issue', 'duplicate'].includes(sel.value)) {
      sel.value = selId === 'findingStatusFilter' ? 'all' : 'open';
    }
  }

  if (isSimple) {
    if (['board', 'claims', 'radar', 'automations'].includes(state.view)) {
      switchView('chat');
    } else if (state.view === 'findings' && ['handoffs', 'secrets'].includes(state.ledgerTab)) {
      setLedgerTab('findings');
    }
    if (state.inspectedAgentId) closeKitchenInspector();
    if (state.diffOpen) closeDiffDrawer();
    if (state.terminalOpen) closeTerminalDrawer();
    if (state.browser.open) closeBrowserDrawer();
    if (state.splitMode !== 'off') setSplitMode('off', { persist: false });
    $('agentForm')?.classList.add('hidden');
    $('filesRow')?.classList.add('hidden');
  }

  renderWorkspaceBar();
  renderWorkspaceGitBar();
  updateHeader();
  renderPlaybookStrip();
  if (state.agents.length || $('rosterList')?.innerHTML) renderRoster();
  updateNotifyBar();
  lastKitchenBarHtml = null;
  renderKitchenBarUI();
  renderPromptQueueUI();
  if (state.view === 'findings') renderFindings();
  if ($('connectDialog')?.open) {
    renderConnectBrowser();
    renderConnectSnippet();
  }
  if ($('playbooksDialog')?.open) openPlaybooksDialog();
  if (!silent && !isSimple && !isTeammateSession()) {
    loadWorkspaceRepos().then(() => loadGitStatus()).catch(() => {});
  }
}

function initWorkspaceMode() {
  const initial = loadWorkspaceMode(window.localStorage, { preset: state.publicConfig.preset });
  applyWorkspaceMode(initial, { persist: false, silent: true });
}

// ---------------- Drawers & Modals ----------------

function closeMobileDrawers() {
  $('leftSidebar').classList.remove('open');
  $('rightPanel').classList.remove('open');
  $('drawerBackdrop').classList.add('hidden');
}

function openLeftDrawer() {
  $('rightPanel').classList.remove('open');
  $('leftSidebar').classList.add('open');
  $('drawerBackdrop').classList.remove('hidden');
}

function openRightDrawer() {
  $('leftSidebar').classList.remove('open');
  $('rightPanel').classList.add('open');
  $('drawerBackdrop').classList.remove('hidden');
}

function closeMobileOverflowMenu() {
  const menu = $('mobileOverflowMenu');
  const btn = $('mobileMoreBtn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function showAuthDialog() {
  state.diffPrDrafts.clear();
  $('compareReviewDialog')?.close();
  $('studioDialog')?.close();
  $('threadsDialog')?.close();
  $('feedbackDialog')?.close();
  $('changesDialog')?.close();
  $('turnActionDialog')?.close();
  const dlg = $('authDialog');
  const desc = $('authOsDesc');
  if (desc) {
    const ua = String(navigator.userAgent || '').toLowerCase();
    const isWin = ua.includes('windows');
    const isMac = ua.includes('mac os') || ua.includes('macintosh');
    desc.innerHTML = isWin
      ? 'Open the <strong>Agent Hub</strong> desktop app to sign in automatically, or sign in to this browser session using your local token file.'
      : isMac
        ? 'Open <strong>Agent Hub.app</strong> to sign in automatically, or sign in to this browser session using your local token file.'
        : 'Open the <strong>Agent Hub</strong> desktop app or run <code>agent-hub start --open</code> to sign in automatically, or choose your local token file below.';
  }
  if (!dlg.open) {
    dlg.showModal();
    $('authChooseFile').focus();
  }
}

function setConnectionState(mode, label) {
  state.roomConnected = mode === 'live';
  renderRoomIndicators();
  const pill = $('connIndicator');
  if (pill) {
    pill.className = `conn-indicator conn-${mode}`;
    pill.title = mode === 'live' ? 'Live SSE stream connected' : label || mode;
  }
  const statusEl = $('connStatusText');
  if (statusEl) {
    statusEl.textContent = mode === 'live' ? '' : mode === 'connecting' ? 'Syncing' : 'Offline';
  }
}

// ---------------- Dynamic Selects & Mention Chips ----------------

let lastAgentOptionsHtml = null;
let lastMentionChipsHtml = null;

function currentActor() {
  return state.publicConfig?.currentActor || null;
}

function isTeammateSession() {
  return String(currentActor()?.role || '').toLowerCase() === 'teammate';
}

function syncActorSession() {
  const actor = currentActor();
  const isTeammate = isTeammateSession();
  $('studioBtn').classList.toggle('hidden', isTeammate);
  if (isTeammate) $('studioDialog').close();
  $('threadsBtn').classList.toggle('hidden', isTeammate);
  $('changesBtn').classList.toggle('hidden', isTeammate);
  if (isTeammate) $('changesDialog').close();
  if (isTeammate && $('threadsDialog').open) {
    $('compareReviewDialog').close();
    $('threadsDialog').close();
  }
  const handle = String(actor?.handle || '').trim();
  const badge = $('teammateBadge');
  if (badge) {
    if (isTeammate && handle) {
      badge.textContent = `@${handle} · Teammate`;
      badge.title = actor?.displayName
        ? `${actor.displayName} (@${handle}) · Teammate session`
        : `@${handle} · Teammate session`;
      badge.classList.remove('hidden');
    } else {
      badge.textContent = '';
      badge.classList.add('hidden');
    }
  }
  document.documentElement.dataset.actorRole = isTeammate ? 'teammate' : 'owner';
  if (isTeammate && handle) {
    state.currentSender = handle;
  }
  $('settingsBtn')?.classList.toggle('hidden', isTeammate);
  $('sidebarSettingsBtn')?.classList.toggle('hidden', isTeammate);
  $('connectAppsBtn')?.classList.toggle('hidden', isTeammate);
  $('inspectorToggleBtn')?.classList.toggle('hidden', isTeammate);
  $('browserDrawerBtn')?.classList.toggle('hidden', isTeammate);
  $('mobileBrowserBtn')?.classList.toggle('hidden', isTeammate);
  document.querySelector('[data-ledger-tab="secrets"]')?.classList.toggle('hidden', isTeammate);
  if (isTeammate) {
    $('needsYouBtn')?.classList.add('hidden');
    $('agentsBtn')?.classList.add('hidden');
    if ($('onboardingDialog')?.open) $('onboardingDialog').close();
    state.usageWindows = null;
    state.computerStatus = null;
    state.workspaceRepos = [];
    state.diffSelectedRepo = '';
    state.projectConfig = null;
    closeBrowserDrawer();
    const bDrawer = $('browserDrawer');
    if (bDrawer) bDrawer.hidden = true;
  }
  const senderSel = $('senderSelect');
  if (senderSel) senderSel.disabled = isTeammate;
  syncRelayModeBtn();
}

function populateAgentControls() {
  const defaultHuman = state.publicConfig.defaultHuman || 'human';
  const teammateHandle = isTeammateSession() ? String(currentActor()?.handle || '').trim() : '';
  const agentsById = new Map(state.agents.map((a) => [a.id, a]));
  const activeAgents = state.agents.filter((a) => a.id && a.id !== 'system' && !a.metadata?.removed_at);
  const ids = [...new Set([teammateHandle, defaultHuman, ...activeAgents.map((a) => a.id)])].filter(
    (id) => id && id !== 'system',
  );
  if (teammateHandle) {
    state.currentSender = teammateHandle;
  } else if (!state.currentSender || !ids.includes(state.currentSender)) {
    state.currentSender = ids[0] || 'human';
  }

  const optionsHtml = ids.map((id) => `<option value="${escHtml(id)}">@${escHtml(id)}</option>`).join('');
  if (optionsHtml !== lastAgentOptionsHtml) {
    lastAgentOptionsHtml = optionsHtml;
    $('senderSelect').innerHTML = optionsHtml;
    const prevClaimOwner = $('claimOwnerSelect').value;
    $('claimOwnerSelect').innerHTML = optionsHtml;
    $('claimOwnerSelect').value = ids.includes(prevClaimOwner) ? prevClaimOwner : state.currentSender;
    const prevFindingOwner = $('findingOwnerSelect').value;
    $('findingOwnerSelect').innerHTML = optionsHtml;
    $('findingOwnerSelect').value = ids.includes(prevFindingOwner) ? prevFindingOwner : state.currentSender;
    if ($('wtAgentList')) {
      $('wtAgentList').innerHTML = ids.map((id) => `<option value="${escHtml(id)}"></option>`).join('');
    }
  }
  $('senderSelect').value = state.currentSender;
  $('senderSelect').disabled = Boolean(teammateHandle);

  const room = state.channel;
  const activeRoster = room && room !== 'all' ? activeChannelRoster(room) : null;
  const mentionableIds = ids.filter((id) => {
    if (id === state.currentSender) return false;
    const a = agentsById.get(id);
    if (a?.metadata?.retired_at || a?.metadata?.removed_at) return false;
    if (room && room !== 'all' && Array.isArray(a?.metadata?.excluded_channels) && a.metadata.excluded_channels.includes(room)) {
      return false;
    }
    if (activeRoster) {
      const mem = getAgentChannelMembership(id, {
        channelRoster: activeRoster,
        reachability: state.reachability,
        channel: room,
        agent: a || null,
      });
      if (mem === 'kicked') return false;
      if (activeRoster.restricted && mem !== 'member') return false;
    }
    return true;
  });
  const sortedMentionable = mentionableIds.slice().sort((aId, bId) => {
    const aObj = agentsById.get(aId);
    const bObj = agentsById.get(bId);
    const aOff = String(aObj?.status || '').toLowerCase() === 'offline' ? 1 : 0;
    const bOff = String(bObj?.status || '').toLowerCase() === 'offline' ? 1 : 0;
    return aOff - bOff;
  });
  const chips = sortedMentionable
    .slice(0, 6)
    .map((id) => {
      const a = agentsById.get(id);
      const name = a?.display_name && a.display_name !== id ? a.display_name : '';
      return `<button type="button" class="mention-chip" data-mention="@${escHtml(id)}" title="${escHtml(name ? `${name} · @${id}` : `@${id}`)}">@${escHtml(id)}</button>`;
    });
  chips.push(`<button type="button" class="mention-chip" data-mention="@all">@all</button>`);
  const chipsHtml = chips.join('');
  if (chipsHtml !== lastMentionChipsHtml) {
    lastMentionChipsHtml = chipsHtml;
    $('mentionChipBar').innerHTML = chipsHtml;
  }
}

// ---------------- Workspaces / Project Sessions (Phase 8) ----------------

function currentWorkspace() {
  return (
    state.workspaces.find((w) => w.id === state.workspaceId) ||
    state.workspaces[0] || { id: 'default', name: 'Default Workspace', cwd: '', description: '' }
  );
}

function workspaceChannels(wsId = state.workspaceId) {
  const id = wsId || 'default';
  return state.channels.filter((c) => (c.workspace_id || 'default') === id);
}

function defaultChannelForWorkspace(wsId = state.workspaceId) {
  const id = wsId || 'default';
  const wsChs = workspaceChannels(id).filter((c) => !c.archived);
  const expectedGeneral = id === 'default' ? 'general' : `${id}__general`;
  return wsChs.find((c) => c.name === expectedGeneral)?.name || wsChs[0]?.name || expectedGeneral;
}

function channelLabel(chOrName) {
  if (!chOrName) return 'general';
  if (typeof chOrName === 'object') return chOrName.display_name || chOrName.name;
  const found = state.channels.find((c) => c.name === chOrName);
  return found?.display_name || chOrName;
}

function isDefaultGeneral(ch) {
  if (!ch) return false;
  const wsId = ch.workspace_id || 'default';
  return ch.name === 'general' || (wsId !== 'default' && ch.name === `${wsId}__general`);
}

function renderWorkspaceBar() {
  const sel = $('workspaceSelect');
  if (!sel) return;
  const list = state.workspaces.filter((w) => !w.archived);
  const items = list.length ? list : [{ id: 'default', name: state.publicConfig.hubName || 'Default Workspace', cwd: '', description: '' }];
  $('workspaceBar')?.classList.toggle('single-workspace', items.length <= 1);
  if (!items.some((w) => w.id === state.workspaceId)) {
    state.workspaceId = items[0].id;
    saveActiveWorkspace(window.localStorage, state.workspaceId);
  }
  sel.innerHTML = items
    .map((w) => `<option value="${escHtml(w.id)}">${escHtml(w.name)}</option>`)
    .join('');
  sel.value = state.workspaceId;

  const ws = currentWorkspace();
  const cwdEl = $('workspaceCwdLabel');
  if (cwdEl) {
    const cwd = (ws.cwd || '').trim();
    cwdEl.textContent = cwd;
    cwdEl.title = cwd ? `Session folder: ${cwd}` : '';
    cwdEl.classList.toggle('hidden', !cwd);
  }
  const newChBtn = $('newChannelBtn');
  if (newChBtn) {
    const label = `New conversation in ${ws.name}`;
    newChBtn.title = label;
    newChBtn.setAttribute('aria-label', label);
  }
  const newChHeading = $('newChHeading');
  if (newChHeading) newChHeading.textContent = `New conversation in ${ws.name}`;
}

async function selectWorkspace(nextWsId, { load = true } = {}) {
  const targetId = String(nextWsId || 'default').trim().toLowerCase() || 'default';
  const prevChannel = composerChannel();
  if (prevChannel) persistCurrentDraft(prevChannel);

  const valid = state.workspaces.some((w) => w.id === targetId && !w.archived) ? targetId : 'default';
  if (valid !== state.workspaceId) {
    $('changesDialog').close();
    $('threadsDialog').close();
    $('compareReviewDialog').close();
    closeThread();
  }
  state.workspaceId = saveActiveWorkspace(window.localStorage, valid);
  state.channel = defaultChannelForWorkspace(state.workspaceId);
  state.pinnedOnly = false;
  state.unreadDividerSeq = null;
  state.replyTo = null;
  state.selectedWorktreeDiffId = null;
  state.selectedWorktreeDiff = null;
  state.worktreeConflict = null;
  state.githubIssues = null;
  state.githubPrs = null;
  state.githubError = '';
  state.workspaceRepos = [];
  state.diffSelectedRepo = '';
  state.projectConfig = null;
  clearRevealedSecrets();
  $('pinnedToggleBtn')?.setAttribute('aria-pressed', 'false');
  $('replyBanner')?.classList.add('hidden');
  clearScreenshot('room');
  if ($('claimProjectFilter')) $('claimProjectFilter').value = 'all';
  if ($('findingProjectFilter')) $('findingProjectFilter').value = 'all';

  renderWorkspaceBar();
  populateChannelAndProjectSelects();
  renderChannels();
  updateHeader();
  restoreChannelDraft(composerChannel());

  if (load) {
    if (state.view === 'board') await loadBoardData();
    else if (state.view === 'radar') await loadRadarData();
    else if (state.view === 'claims') {
      if (state.claimsViewMode === 'worktrees') await loadWorktrees();
      else await loadClaims();
    } else if (state.view === 'findings') await loadFindings();
    else await loadMessages();
    await Promise.all([
      loadOverview(),
      loadAttention(),
      loadNeedsYou().catch(() => {}),
      loadUsageData(),
      loadReachability().catch(() => {}),
      loadChannelMembers().catch(() => {}),
    ]);
  }
}

let wsDlgMode = 'create';

function openWorkspaceDialog(mode = 'create') {
  wsDlgMode = mode === 'edit' ? 'edit' : 'create';
  const ws = currentWorkspace();
  const isEdit = wsDlgMode === 'edit';
  $('wsDlgTitle').textContent = isEdit ? `Session settings · ${ws.name}` : 'New Project Session';
  $('wsSaveBtn').textContent = isEdit ? 'Save Changes' : 'Create Session';
  $('wsNameInput').value = isEdit ? ws.name || '' : '';
  $('wsCwdInput').value = isEdit ? ws.cwd || '' : '';
  $('wsDescInput').value = isEdit ? ws.description || '' : '';
  $('wsDlgErr').textContent = '';

  const delBtn = $('wsDeleteBtn');
  if (delBtn) {
    delBtn.classList.toggle('hidden', !isEdit || ws.id === 'default');
    delBtn.dataset.confirmArmed = '';
    delBtn.classList.remove('is-armed');
    delBtn.textContent = 'Delete session';
  }

  const starterSec = $('wsStarterSection');
  const starterList = $('wsStarterProviders');
  if (starterSec && starterList) {
    const showStarters = !isEdit && Boolean(state.publicConfig.runnersEnabled);
    starterSec.classList.toggle('hidden', !showStarters);
    if (showStarters) {
      const providers = [
        { id: 'claude', label: 'Claude Code' },
        { id: 'codex', label: 'Codex CLI' },
        { id: 'antigravity', label: 'Antigravity (agy)' },
      ];
      starterList.innerHTML = providers
        .map(
          (p) => `<label class="ws-starter-chip"><input type="checkbox" value="${escHtml(p.id)}" /><span>${escHtml(p.label)}</span></label>`,
        )
        .join('');
    }
  }

  $('workspaceDialog').showModal();
  $('wsNameInput').focus();
  if (isEdit) $('wsNameInput').select();
}

function bindWorkspaceDialog() {
  $('workspaceSelect')?.addEventListener('change', (e) => {
    selectWorkspace(e.target.value);
  });
  $('newWorkspaceBtn')?.addEventListener('click', () => openWorkspaceDialog('create'));
  $('editWorkspaceBtn')?.addEventListener('click', () => openWorkspaceDialog('edit'));
  $('closeWorkspaceBtn')?.addEventListener('click', () => $('workspaceDialog').close());
  $('wsCancelBtn')?.addEventListener('click', () => $('workspaceDialog').close());
  $('workspaceDialog')?.addEventListener('click', (e) => {
    if (e.target === $('workspaceDialog')) $('workspaceDialog').close();
  });
  $('wsDeleteBtn')?.addEventListener('click', async () => {
    const ws = currentWorkspace();
    if (!ws || ws.id === 'default') return;
    if (!armDestructiveButton($('wsDeleteBtn'))) return;
    try {
      const res = await api(`/api/workspaces/${encodeURIComponent(ws.id)}`, { method: 'DELETE' });
      if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
      if (Array.isArray(res.channels)) state.channels = res.channels;
      $('workspaceDialog').close();
      await selectWorkspace('default');
      showToast(`Session "${ws.name}" deleted (exports saved)`, 'info', 3000);
    } catch (err) {
      $('wsDlgErr').textContent = err.message;
    }
  });
  $('workspaceForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('wsDlgErr').textContent = '';
    const name = $('wsNameInput').value.trim();
    const cwd = $('wsCwdInput').value.trim();
    const description = $('wsDescInput').value.trim();
    if (!name) {
      $('wsDlgErr').textContent = 'Session name is required.';
      return;
    }
    try {
      if (wsDlgMode === 'edit') {
        const res = await api(`/api/workspaces/${encodeURIComponent(state.workspaceId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, cwd, description }),
        });
        if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
        $('workspaceDialog').close();
        renderWorkspaceBar();
        updateHeader();
        showToast(`Session "${res.workspace.name}" updated`, 'success');
      } else {
        const starter_providers = [...document.querySelectorAll('#wsStarterProviders input:checked')].map((i) => i.value);
        const res = await api('/api/workspaces', {
          method: 'POST',
          body: JSON.stringify({ name, cwd, description, starter_providers }),
        });
        if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
        if (Array.isArray(res.channels)) state.channels = res.channels;
        $('workspaceDialog').close();
        await selectWorkspace(res.workspace.id);
        const started = Array.isArray(res.created_agents) ? res.created_agents.length : 0;
        const warnCount = Array.isArray(res.agent_warnings) ? res.agent_warnings.length : 0;
        showToast(
          started
            ? `Session "${res.workspace.name}" ready (${started} built-in ${started === 1 ? 'agent' : 'agents'} added)`
            : warnCount
              ? `Session "${res.workspace.name}" ready (${warnCount} starter agent warning)`
              : `Session "${res.workspace.name}" ready`,
          'success',
          3200,
        );
      }
    } catch (err) {
      $('wsDlgErr').textContent = err.message;
    }
  });
}

/** Channels you can post to in the active session (archived ones are read-only and listed apart). */
function activeChannels() {
  return workspaceChannels().filter((c) => !c.archived);
}

function populateChannelAndProjectSelects() {
  const active = activeChannels();
  const chOpts = active
    .map((c) => `<option value="${escHtml(c.name)}">#${escHtml(c.display_name || c.name)}</option>`)
    .join('');
  const prevTarget = $('postChannelSelect').value;
  const fallbackCh = defaultChannelForWorkspace();
  $('postChannelSelect').innerHTML = chOpts || `<option value="${escHtml(fallbackCh)}">#general</option>`;
  if (active.some((c) => c.name === prevTarget)) {
    $('postChannelSelect').value = prevTarget;
  }

  const allProjects = [...new Set([...state.projects, ...workspaceChannels().map((c) => c.display_name || c.name)])].sort();
  const buildProjOpts = (curVal) =>
    `<option value="all">All projects</option>${allProjects
      .map((p) => `<option value="${escHtml(p)}" ${p === curVal ? 'selected' : ''}>${escHtml(p)}</option>`)
      .join('')}`;

  $('claimProjectFilter').innerHTML = buildProjOpts($('claimProjectFilter').value);
  $('findingProjectFilter').innerHTML = buildProjOpts($('findingProjectFilter').value);
}

// ---------------- Rendering ----------------

function updateChatFilters() {
  const toggle = $('chatFiltersToggle');
  const bar = $('chatFilterBar');
  const inChat = state.view === 'chat';
  const labels = [];
  for (const button of bar.querySelectorAll('[data-kind]')) {
    const selected = button.dataset.kind === state.kindFilter;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
    if (selected && button.dataset.kind !== 'all') labels.push(button.textContent);
  }
  const mentions = $('mentionsOnlyBtn');
  mentions.classList.toggle('active', state.mentionsOnly);
  mentions.setAttribute('aria-pressed', String(state.mentionsOnly));
  if (state.mentionsOnly) labels.push(mentions.textContent);
  const pinnedBtn = $('pinnedToggleBtn');
  if (pinnedBtn) {
    pinnedBtn.classList.toggle('active', state.pinnedOnly);
    pinnedBtn.setAttribute('aria-pressed', String(state.pinnedOnly));
    if (state.pinnedOnly) labels.push('Pinned');
  }
  toggle.textContent = ['Filters', ...labels].join(' · ');
  toggle.classList.toggle('active-toggle', labels.length > 0);
  toggle.classList.toggle('hidden', !inChat);
  bar.classList.toggle('hidden', !inChat || toggle.getAttribute('aria-expanded') !== 'true');
}

function updateHeader() {
  clearScreenshotForOtherChannel();
  const labels = state.publicConfig.labels || {};
  const isChat = state.view === 'chat';
  updateChatFilters();
  $('pinnedToggleBtn').classList.toggle('hidden', !isChat);
  $('popoutChannelBtn')?.classList.toggle('hidden', !isChat);
  $('mobilePopoutBtn')?.classList.toggle('hidden', !isChat);
  $('postChannelSelect').classList.toggle('hidden', state.channel !== 'all');

  const ws = currentWorkspace();
  const isSimple = state.uiMode === 'simple';
  if (state.view === 'board') {
    $('topTitle').textContent = 'Command Board';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `${ws.name} · Keep track of who is working on what`
      : 'Keep track of who is working on what';
  } else if (state.view === 'radar') {
    $('topTitle').textContent = 'Swarm Radar';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `${ws.name} · Live map of how your AIs work together`
      : 'Live map of how your AIs work together';
  } else if (state.view === 'claims') {
    $('topTitle').textContent = labels.claimsTitle || 'Work Scopes & Claims';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `${ws.name} · Claim files or tasks so AIs don't overwrite each other`
      : "Claim files or tasks so AIs don't overwrite each other";
  } else if (state.view === 'findings') {
    $('topTitle').textContent = isSimple ? 'Notes' : labels.ledgerTab || 'Ledger';
    const ledgerSub = isSimple
      ? 'Saved notes and things for your AIs to remember'
      : 'Saved notes, decisions, and shared keys';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `${ws.name} · ${ledgerSub}`
      : ledgerSub;
  } else if (state.view === 'automations') {
    $('topTitle').textContent = 'Routines & Skills';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `${ws.name} · Scheduled Cron jobs, hooks, Cron Inbox, and reusable /skills`
      : 'Scheduled Cron jobs, hooks, Cron Inbox, and reusable /skills';
  } else if (state.channel === 'all') {
    $('topTitle').textContent = '* all channels';
    $('topTopic').textContent = state.workspaceId !== 'default'
      ? `Every conversation across ${ws.name}`
      : 'Every conversation across your workspace';
  } else {
    const ch = state.channels.find((c) => c.name === state.channel);
    $('topTitle').textContent = `#${channelLabel(ch || state.channel)}${ch?.archived ? ' (archived)' : ''}`;
    $('topTopic').textContent = ch?.topic || 'Chat with your connected AIs in one place';
    const pinCount = ch?.pinned_count || 0;
    $('pinnedBtnLabel').textContent = pinCount > 0 ? `Pinned (${pinCount})` : 'Pinned';
  }

  syncLatestSeqDisplays();
  syncArchivedComposer();
  syncRelayModeBtn();
  renderInlineRelayBannerUI();
}

/** In an archived channel the composer is off, with a note saying how to post again. */
function syncArchivedComposer() {
  const ch = state.view === 'chat' && state.channel !== 'all' ? state.channels.find((c) => c.name === state.channel) : null;
  const archived = Boolean(ch?.archived);
  $('msgInput').disabled = archived;
  $('sendBtn').disabled = archived || sendingMessage;
  if ($('voiceDictateBtn')) $('voiceDictateBtn').disabled = archived;
  if (archived && state.voice.active) stopVoiceDictation();
  let note = document.getElementById('archivedNote');
  if (archived && !note) {
    note = document.createElement('div');
    note.id = 'archivedNote';
    note.className = 'composer-archived-note';
    $('composerWrap').prepend(note);
  }
  if (note) {
    note.classList.toggle('hidden', !archived);
    if (archived) note.textContent = `#${channelLabel(ch)} is archived and read-only. Open its settings (⋯) and choose Unarchive to post here again.`;
  }
}

// ---------- Channel settings: rename, topic, archive / unarchive, delete ----------
const chDlg = { name: '', label: '', mode: '' };

function openChannelDialog(name, focusField = null) {
  const ch = state.channels.find((c) => c.name === name);
  if (!ch) return;
  chDlg.name = ch.name;
  chDlg.label = channelLabel(ch);
  chDlg.mode = '';
  const isGeneral = isDefaultGeneral(ch);
  $('chDlgTitle').textContent = `#${chDlg.label} settings`;
  $('chDlgName').value = chDlg.label;
  $('chDlgName').disabled = isGeneral;
  $('chDlgTopic').value = ch.topic || '';
  $('chDlgInfo').textContent = `${ch.message_count || 0} messages${ch.archived ? ' · archived (read-only)' : ''}${isGeneral ? ' · #general cannot be renamed, archived or deleted' : ''}`;
  $('chDlgArchive').textContent = ch.archived ? 'Unarchive' : 'Archive…';
  $('chDlgArchive').classList.toggle('hidden', isGeneral);
  $('chDlgDelete').classList.toggle('hidden', isGeneral);
  $('chDlgMain').classList.remove('hidden');
  $('chDlgConfirm').classList.add('hidden');
  $('chDlgErr').textContent = '';
  $('channelDialog').showModal();
  const target = focusField === 'topic' || isGeneral ? $('chDlgTopic') : $('chDlgName');
  target.focus();
  if (focusField === 'name' && !isGeneral) target.select();
}

function showChannelConfirm(mode) {
  const ch = state.channels.find((c) => c.name === chDlg.name);
  if (!ch) return;
  chDlg.mode = mode;
  const label = channelLabel(ch);
  const n = ch.message_count || 0;
  if (mode === 'archive') {
    $('chDlgConfirmText').textContent = `Archive #${label}? It moves to Archived and becomes read-only: nobody can post there and agents stop answering in it. A reply that is already being written still lands there. Its ${n} messages stay searchable, and Unarchive brings it back.`;
    $('chDlgConfirmBtn').textContent = 'Archive channel';
    $('chDlgConfirmBtn').className = 'btn-primary btn-xs';
    $('chDlgTypeWrap').classList.add('hidden');
    $('chDlgConfirmBtn').disabled = false;
  } else {
    $('chDlgConfirmText').textContent = `Delete #${label} and its ${n} messages from the hub? A JSON export is saved to the hub's data/exports folder first. After that the channel, its messages, reactions and search entries are gone from the hub. Archive instead to keep it searchable.`;
    $('chDlgConfirmBtn').textContent = 'Delete channel';
    $('chDlgConfirmBtn').className = 'btn-danger btn-xs';
    $('chDlgTypeWrap').classList.remove('hidden');
    $('chDlgTypeLabel').textContent = `Type ${label} to confirm`;
    $('chDlgTypeName').value = '';
    $('chDlgConfirmBtn').disabled = true;
  }
  $('chDlgMain').classList.add('hidden');
  $('chDlgConfirm').classList.remove('hidden');
  $('chDlgErr').textContent = '';
  (mode === 'delete' ? $('chDlgTypeName') : $('chDlgConfirmBtn')).focus();
}

async function channelRequest(method, body) {
  return api(`/api/channels/${encodeURIComponent(chDlg.name)}`, { method, body: body ? JSON.stringify(body) : undefined });
}

async function refreshChannels() {
  try {
    const data = await api('/api/channels?include_archived=true');
    state.channels = data.channels || state.channels;
  } catch {
    /* keep what we have */
  }
}

function bindChannelDialog() {
  $('chDlgCancel').addEventListener('click', () => $('channelDialog').close());
  $('chDlgBack').addEventListener('click', () => {
    $('chDlgConfirm').classList.add('hidden');
    $('chDlgMain').classList.remove('hidden');
  });
  $('chDlgArchive').addEventListener('click', async () => {
    const ch = state.channels.find((c) => c.name === chDlg.name);
    if (!ch) return;
    if (!ch.archived) return showChannelConfirm('archive');
    try {
      await channelRequest('PATCH', { archived: false });
      $('channelDialog').close();
      showToast(`#${channelLabel(ch)} is active again`, 'success');
    } catch (err) {
      $('chDlgErr').textContent = err.message;
    }
  });
  $('chDlgDelete').addEventListener('click', () => showChannelConfirm('delete'));
  $('chDlgTypeName').addEventListener('input', () => {
    const typed = $('chDlgTypeName').value.trim();
    $('chDlgConfirmBtn').disabled = typed !== chDlg.label && typed !== chDlg.name;
  });
  $('chDlgConfirmBtn').addEventListener('click', async () => {
    try {
      if (chDlg.mode === 'archive') {
        await channelRequest('PATCH', { archived: true });
        showToast(`#${chDlg.label} archived`, 'success');
      } else if (chDlg.mode === 'delete') {
        const typed = $('chDlgTypeName').value.trim();
        if (typed !== chDlg.label && typed !== chDlg.name) return;
        const res = await channelRequest('DELETE');
        syncPinnedChannelDelete(chDlg.name);
        const stranded = (res.agents_without_channels || []).map((a) => '@' + a).join(', ');
        showToast(`#${chDlg.label} deleted (${res.deleted_messages} messages). Export saved.${stranded ? ` ${stranded} listened only there and now listen nowhere.` : ''}`, 'success');
        if (state.channel === chDlg.name) state.channel = defaultChannelForWorkspace();
      }
      $('channelDialog').close();
      await refreshChannels();
      renderChannels();
      updateHeader();
      if (chDlg.mode === 'delete') loadMessages();
    } catch (err) {
      $('chDlgErr').textContent = err.message;
    }
  });
  $('channelDlgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ch = state.channels.find((c) => c.name === chDlg.name);
    if (!ch) return;
    const body = {};
    const newName = $('chDlgName').value.trim().replace(/^#/, '');
    if (!isDefaultGeneral(ch) && newName && newName !== chDlg.label && newName !== ch.name) {
      if (!/^[a-z0-9_-]{1,64}$/.test(newName)) {
        $('chDlgErr').textContent = 'Use lowercase letters, digits, - and _ (up to 64).';
        return;
      }
      body.name = newName;
    }
    if ($('chDlgTopic').value.trim() !== (ch.topic || '')) body.topic = $('chDlgTopic').value.trim();
    if (!Object.keys(body).length) return $('channelDialog').close();
    try {
      const res = await channelRequest('PATCH', body);
      if (body.name && res?.channel?.name) {
        syncPinnedChannelRename(ch.name, res.channel.name);
      }
      if (body.name && state.channel === ch.name) state.channel = res.channel.name;
      $('channelDialog').close();
      await refreshChannels();
      renderChannels();
      updateHeader();
      showToast(body.name ? `#${chDlg.label} renamed to #${channelLabel(res.channel)}` : 'Topic saved', 'success');
    } catch (err) {
      $('chDlgErr').textContent = err.message;
    }
  });
}

// ---------- Memory drawer and "Remember" ----------
async function openMemoryDialog(prefill = null, initialTab = 'notes') {
  const agents = [...new Set([...Object.keys(managedAgentStates()), ...state.agents.map((a) => a.id)])]
    .filter((id) => id && id !== 'system' && id !== state.publicConfig.defaultHuman)
    .sort();
  $('memAgent').innerHTML = agents.map((id) => `<option value="${escHtml(id)}">@${escHtml(id)}</option>`).join('');
  setMemoryRoom(prefill?.channel || (state.channel !== 'all' ? state.channel : 'general'));
  $('memFilters').querySelector(prefill ? '[value="room"]' : '[value="all"]').checked = true;
  $('memScope').value = 'room';
  $('memAgent').classList.add('hidden');
  $('memProjectDir').classList.add('hidden');
  $('memProjectDir').value = state.publicConfig.rootDir || '';
  $('memShowArchived').checked = false;
  $('memContent').value = prefill?.content || '';
  rememberSeq = prefill?.seq || null;
  $('memErr').textContent = '';
  $('memSearch').value = '';
  state.memoryTab = initialTab || 'notes';
  syncMemoryDrawerTabs();
  if (!$('memoryDialog').open) $('memoryDialog').showModal();
  if (state.memoryTab === 'notes') {
    $('memContent').focus();
    await loadMemoryList();
  } else {
    await loadMemoryProfiles();
  }
}

function syncMemoryDrawerTabs() {
  const tab = state.memoryTab || 'notes';
  const tabsEl = $('memoryDrawerTabs');
  if (tabsEl) {
    tabsEl.querySelectorAll('[data-mem-tab]').forEach((btn) => {
      const active = btn.dataset.memTab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      if (btn.dataset.memTab === 'workspace') {
        btn.textContent = state.uiMode === 'simple' ? 'Project Memory' : 'Workspace Memory (MEMORY.md)';
      }
    });
  }
  $('memoryNotesPane')?.classList.toggle('hidden', tab !== 'notes');
  $('memoryProfilePane')?.classList.toggle('hidden', tab === 'notes');
  if (tab !== 'notes') renderMemoryProfilePane();
}

function renderMemoryProfilePane() {
  const pane = $('memoryProfilePane');
  if (!pane) return;
  const scope = state.memoryTab === 'workspace' ? 'workspace' : state.memoryTab === 'soul' ? 'soul' : 'user';
  const prof = state.memoryProfiles?.[scope] || { content: '', updatedAt: '', diskPath: '' };
  if (scope === 'soul') {
    pane.innerHTML = renderSoulProfileEditor({
      content: prof.content || '',
      updatedAt: prof.updatedAt || '',
      diskPath: prof.diskPath || '',
      maxChars: prof.maxChars || SOUL_PROFILE_LIMIT,
      syncDisk: prof.syncDisk !== false,
      saving: Boolean(state.memoryProfileSaving),
    });
    return;
  }
  pane.innerHTML = renderMemoryProfileEditor({
    scope,
    content: prof.content || '',
    updatedAt: prof.updatedAt || '',
    diskPath: prof.diskPath || '',
    syncDisk: prof.syncDisk !== false,
    saving: Boolean(state.memoryProfileSaving),
    uiMode: state.uiMode,
  });
}

async function loadMemoryProfiles() {
  try {
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const res = await api(`/api/memory/profiles?workspace=${wsQs}`);
    const profiles = res?.profiles || res || {};
    const u = profiles.user || res?.user || {};
    const w = profiles.workspace || profiles.memory || res?.workspace || res?.memory || {};
    const s = profiles.soul || res?.soul || {};
    state.memoryProfiles = {
      user: {
        content: typeof u === 'string' ? u : String(u.content || ''),
        updatedAt: u.updated_at || u.updatedAt || '',
        diskPath: u.disk_path || u.diskPath || '',
      },
      workspace: {
        content: typeof w === 'string' ? w : String(w.content || ''),
        updatedAt: w.updated_at || w.updatedAt || '',
        diskPath: w.disk_path || w.diskPath || '',
      },
      soul: {
        content: typeof s === 'string' ? s : String(s.content || ''),
        updatedAt: s.updated_at || s.updatedAt || '',
        diskPath: s.disk_path || s.diskPath || '',
        maxChars: Number(s.maxChars || s.max_chars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT,
      },
    };
  } catch {
    /* keep cached profiles */
  }
  const pane = $('memoryProfilePane');
  const activeEl = document.activeElement;
  const userTypingInPane =
    pane && activeEl && pane.contains(activeEl) && (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT');
  if (state.memoryTab !== 'notes' && !userTypingInPane) renderMemoryProfilePane();
}

let rememberSeq = null;
let memoryRoom = 'general';
let memoryListRequest = 0;

function setMemoryRoom(channel) {
  memoryRoom = channel;
  $('memScope').options[0].textContent = channel ? `Room #${channel}` : 'Room deleted';
  $('memRoomFilterLabel').textContent = channel ? `#${channel}` : 'Deleted room';
}

async function loadMemoryList() {
  const request = ++memoryListRequest;
  try {
    const q = $('memSearch').value.trim();
    const scope = $('memFilters').querySelector('input[name="memFilter"]:checked').value;
    const showArchived = $('memShowArchived')?.checked === true;
    const qs = new URLSearchParams();
    if (q) qs.set('query', q);
    if (scope !== 'all') qs.set('scope', scope);
    if (scope === 'room' && memoryRoom) qs.set('channel', memoryRoom);
    if (showArchived) qs.set('include_archived', 'true');
    const { memory } = scope === 'room' && !memoryRoom ? { memory: [] } : await api(`/api/memory?${qs}`);
    if (request !== memoryListRequest) return;
    const groups = new Map();
    for (const n of memory) {
      const key =
        n.scope === 'room'
          ? `Room #${n.channel}`
          : n.scope === 'project'
            ? `Project ${n.project_dir || '(folder)'}`
            : n.scope === 'shared'
              ? 'Shared with all agents'
              : `Only @${n.agent_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }
    $('memoryList').innerHTML = memory.length
      ? [...groups.entries()]
          .map(
            ([title, notes]) => `<section class="memory-group"><h3>${escHtml(title)}</h3><ul>${notes
              .map(
                (n) => `<li class="memory-note${n.archived ? ' is-archived' : ''}">
                  <span class="memory-text">${n.supersedes_id ? `<span class="tag-pill">supersedes #${Number(n.supersedes_id)}</span> ` : ''}${n.archived ? '<span class="tag-pill">archived</span> ' : ''}${escHtml(n.content)}</span>
                  <span class="mono-meta">#${Number(n.id)} · ${escHtml(formatRelativeTime(n.created_at))}${n.last_used_at && n.last_used_at !== n.created_at ? ` · used ${escHtml(formatRelativeTime(n.last_used_at))}` : ''}${n.source ? ` · ${escHtml(n.source)}` : ''}</span>
                  <button type="button" class="btn-secondary btn-xs" data-archive-note="${n.id}" data-archived="${n.archived ? '1' : '0'}">${n.archived ? 'Restore' : 'Archive'}</button>
                  <button type="button" class="ghost-icon-btn" data-del-note="${n.id}" aria-label="Delete note">${iconSvg('trash')}</button></li>`,
              )
              .join('')}</ul></section>`,
          )
          .join('')
      : `<p class="mono-meta">${q ? 'No matching notes.' : 'No notes for this selection yet.'}</p>`;
  } catch (err) {
    if (request !== memoryListRequest) return;
    $('memoryList').innerHTML = `<p class="form-error">${escHtml(err.message)}</p>`;
  }
}

function bindMemoryDialog() {
  $('memoryDrawerTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mem-tab]');
    if (!btn) return;
    state.memoryTab = btn.dataset.memTab;
    syncMemoryDrawerTabs();
    if (state.memoryTab === 'notes') loadMemoryList();
    else loadMemoryProfiles();
  });
  $('memoryProfilePane')?.addEventListener('input', (e) => {
    const ta = e.target.closest('textarea[name="content"]');
    if (!ta) return;
    const form = ta.closest('[data-memory-profile-form]');
    const scope = form?.dataset.memoryProfileForm || 'user';
    const limit =
      scope === 'soul'
        ? Number(form?.dataset.profileLimit || state.memoryProfiles?.soul?.maxChars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT
        : scope === 'user'
          ? USER_PROFILE_LIMIT
          : WORKSPACE_MEMORY_LIMIT;
    const len = ta.value.length;
    const pct = Math.min(100, Math.round((len / limit) * 100));
    const countEl = form?.querySelector('[data-profile-count]');
    if (countEl) {
      countEl.textContent = scope === 'soul' ? formatSoulCharBudget(len, limit) : `${len} / ${limit} chars`;
      countEl.classList.toggle('is-exceeded', len > limit);
      countEl.classList.toggle('is-warn', len <= limit && pct >= 85);
    }
    const meter = form?.querySelector('[data-profile-meter]');
    if (meter) {
      meter.value = pct;
      meter.classList.toggle('is-exceeded', len > limit);
      meter.classList.toggle('is-warn', len <= limit && pct >= 85);
    }
  });
  $('memoryProfilePane')?.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-memory-profile-form]');
    if (!form) return;
    e.preventDefault();
    const scope = form.dataset.memoryProfileForm || 'user';
    const content = form.querySelector('textarea[name="content"]')?.value || '';
    const syncDisk = form.querySelector('input[name="syncDisk"]')?.checked !== false;
    state.memoryProfileSaving = true;
    renderMemoryProfilePane();
    try {
      const res = await api('/api/memory/profiles', {
        method: 'PUT',
        body: JSON.stringify({
          scope,
          workspace_id: state.workspaceId || 'default',
          workspace: state.workspaceId || 'default',
          content,
          syncDisk,
        }),
      });
      const updated = res?.profile || res?.[scope] || res || {};
      state.memoryProfiles[scope] = {
        ...(state.memoryProfiles[scope] || {}),
        content,
        updatedAt: updated.updated_at || new Date().toISOString(),
        diskPath: updated.disk_path || state.memoryProfiles[scope]?.diskPath || '',
        ...(scope === 'soul'
          ? { maxChars: Number(updated.maxChars || updated.max_chars || state.memoryProfiles.soul?.maxChars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT }
          : {}),
        syncDisk,
      };
      showToast(
        scope === 'soul'
          ? 'Saved Room Persona (SOUL.md)'
          : scope === 'user'
            ? 'Saved About Me (USER.md)'
            : 'Saved Workspace Memory (MEMORY.md)',
        'success',
      );
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      state.memoryProfileSaving = false;
      renderMemoryProfilePane();
    }
  });
  $('memFilters').addEventListener('change', loadMemoryList);
  $('memoryBtn').addEventListener('click', () => openMemoryDialog());
  $('closeMemoryBtn').addEventListener('click', () => $('memoryDialog').close());
  $('memScope').addEventListener('change', () => {
    $('memAgent').classList.toggle('hidden', $('memScope').value !== 'private');
    $('memProjectDir').classList.toggle('hidden', $('memScope').value !== 'project');
  });
  let searchTimer = null;
  $('memSearch').addEventListener('input', () => {
    ++memoryListRequest;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadMemoryList, 200);
  });
  $('memoryDialog')?.addEventListener('close', () => {
    if (state.view === 'findings') loadLedgerMemory();
  });
  $('memoryList').addEventListener('click', async (e) => {
    const arch = e.target.closest('[data-archive-note]');
    if (arch) {
      try {
        const nextArchived = arch.dataset.archived !== '1';
        await api(`/api/memory/${arch.dataset.archiveNote}/archive`, {
          method: 'POST',
          body: JSON.stringify({ archived: nextArchived }),
        });
        loadMemoryList();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const del = e.target.closest('[data-del-note]');
    if (!del) return;
    try {
      await api(`/api/memory/${del.dataset.delNote}`, { method: 'DELETE' });
      loadMemoryList();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('memoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const scope = $('memScope').value;
    if (scope === 'room' && !memoryRoom) {
      $('memErr').textContent = 'This room was deleted. Choose another audience or open Memory in a different room.';
      return;
    }
    try {
      await api('/api/memory', {
        method: 'POST',
        body: JSON.stringify({
          content: $('memContent').value,
          scope,
          channel: memoryRoom || undefined,
          agent: scope === 'private' ? $('memAgent').value : undefined,
          project_dir: scope === 'project' ? $('memProjectDir').value.trim() : undefined,
          from_seq: rememberSeq || undefined,
        }),
      });
      $('memContent').value = '';
      rememberSeq = null;
      showToast('Note saved', 'success');
      loadMemoryList();
    } catch (err) {
      $('memErr').textContent = err.message;
    }
  });
}

/** New-channel form, with chips for managed agents that only listen in chosen channels. */
function openNewChannelForm() {
  const ws = currentWorkspace();
  if ($('newChHeading')) $('newChHeading').textContent = `New conversation in ${ws.name}`;
  $('newChannelForm').classList.remove('hidden');
  const restricted = Object.values(managedAgentStates()).filter((a) => a.config.channels?.length);
  $('newChAgents').innerHTML = restricted.length
    ? `<span>Also listens here:</span>${restricted
        .map((a) => `<label><input type="checkbox" value="${escHtml(a.config.id)}" /> @${escHtml(a.config.id)}</label>`)
        .join('')}`
    : '';
  $('newChName').focus();
}

function updateDocumentTitle() {
  const wsNames = new Set(workspaceChannels().map((c) => c.name));
  const unreadChannels = Object.entries(state.unreadByChannel || {}).reduce(
    (sum, [ch, n]) => (!wsNames.has(ch) || isChannelMuted(state.mutedChannels, ch, state.workspaceId) ? sum : sum + (Number(n) || 0)),
    0,
  );
  const unread = unreadChannels + (state.unreadBelow || 0);
  const approvals = runnerSnapshot().approvals.length;
  const attention = Math.max(0, Number(state.attention?.count || 0));
  const hubBase = state.publicConfig.hubName || 'Agent Hub Studio';
  const hubName = state.workspaceId !== 'default' ? `${currentWorkspace().name} · ${hubBase}` : hubBase;
  const nextTitle = formatWindowTitle({
    hubName,
    approvals,
    unread,
    attention,
  });
  document.title = nextTitle;
  try {
    const tauriWin = window.__TAURI__?.window?.getCurrentWindow?.();
    if (tauriWin && typeof tauriWin.setTitle === 'function') {
      tauriWin.setTitle(nextTitle).catch?.(() => {});
    }
  } catch {
    /* browser environment */
  }
}

function syncMarkAllReadBtn() {
  const btn = $('markAllReadBtn');
  if (!btn) return;
  const wsNames = new Set(workspaceChannels().map((c) => c.name));
  const totalUnread = Object.entries(state.unreadByChannel).reduce(
    (sum, [ch, n]) => (wsNames.has(ch) ? sum + (Number(n) || 0) : sum),
    0,
  );
  btn.classList.toggle('hidden', totalUnread === 0);
}

function syncComposerRows(el = $('msgInput'), minRows = 2, maxRows = 8) {
  if (!el) return;
  el.rows = computeTextareaRows(el.value, { minRows, maxRows });
}

function persistCurrentDraft(channel = composerChannel()) {
  if (!channel) return;
  const hadDraft = Boolean(getChannelDraft(state.drafts, channel, state.workspaceId));
  state.drafts = saveChannelDraft(window.localStorage, channel, $('msgInput').value, state.workspaceId);
  const hasDraft = Boolean(getChannelDraft(state.drafts, channel, state.workspaceId));
  if (hadDraft !== hasDraft) renderChannels();
}

function restoreChannelDraft(channel = composerChannel()) {
  const box = $('msgInput');
  if (!box) return;
  box.value = getChannelDraft(state.drafts, channel, state.workspaceId);
  syncComposerRows(box, 2, 8);
  updateNotifyBar();
  renderKitchenBarUI();
}

function selectChannel(nextChannel, { resetPinned = true } = {}) {
  const prevChannel = composerChannel();
  if (prevChannel && prevChannel !== nextChannel) {
    persistCurrentDraft(prevChannel);
  }
  state.channel = nextChannel;
  state.blindCompose = false;
  state.rosterAddSectionOpen = false;
  state.rosterOfflineSectionOpen = false;
  if (resetPinned) {
    state.pinnedOnly = false;
    $('pinnedToggleBtn').setAttribute('aria-pressed', 'false');
  }
  switchView('chat');
  populateAgentControls();
  renderKitchenInspectorUI();
  restoreChannelDraft(composerChannel());
  loadMessages();
  loadReachability().catch(() => {});
  loadChannelMembers().catch(() => {});
  loadGitStatus().catch(() => {});
  if (state.diffOpen || state.splitMode === 'diff') refreshDiffDrawer().catch(() => {});
  if (state.terminalOpen || state.splitMode === 'terminal') loadTerminalData().catch(() => {});
}

function markAllChannelsRead() {
  const wsChs = workspaceChannels();
  for (const c of wsChs) {
    if (c?.name) {
      delete state.unreadByChannel[c.name];
      if (state.latestSeq > 0) {
        state.lastReadByChannel = saveLastRead(window.localStorage, c.name, state.latestSeq, state.workspaceId);
      }
    }
  }
  state.unreadBelow = 0;
  state.unreadDividerSeq = null;
  $('jumpBottomBtn').classList.add('hidden');
  renderChannels();
  if (state.view === 'chat') renderMessages({ stickToBottom: false });
  updateDocumentTitle();
  showToast('All channels marked read', 'info', 1800);
}

function resetFeedFilters() {
  state.kindFilter = 'all';
  state.pinnedOnly = false;
  state.mentionsOnly = false;
  state.search = '';
  $('searchBox').value = '';
  $('clearSearchBtn').classList.add('hidden');
  $('pinnedToggleBtn').setAttribute('aria-pressed', 'false');
  updateChatFilters();
  loadMessages();
}

const confirmTimers = new WeakMap();
function armDestructiveButton(btn) {
  if (!btn) return false;
  if (btn.dataset.confirmArmed === '1') {
    clearTimeout(confirmTimers.get(btn));
    confirmTimers.delete(btn);
    btn.dataset.confirmArmed = '';
    btn.classList.remove('is-armed');
    if (btn.dataset.confirmOrigHtml !== undefined) {
      btn.innerHTML = btn.dataset.confirmOrigHtml;
      delete btn.dataset.confirmOrigHtml;
    }
    return true;
  }
  btn.dataset.confirmArmed = '1';
  btn.dataset.confirmOrigHtml = btn.innerHTML;
  btn.textContent = 'Sure?';
  btn.classList.add('is-armed');
  const timer = setTimeout(() => {
    if (!btn.isConnected) return;
    btn.dataset.confirmArmed = '';
    btn.classList.remove('is-armed');
    if (btn.dataset.confirmOrigHtml !== undefined) {
      btn.innerHTML = btn.dataset.confirmOrigHtml;
      delete btn.dataset.confirmOrigHtml;
    }
  }, 3500);
  confirmTimers.set(btn, timer);
  return false;
}

function findLoadedMessageBySeq(seq) {
  const num = Number(seq);
  const fromFeed = state.messages.find((m) => Number(m.seq) === num);
  const fromThread =
    Number(state.threadData?.root?.seq) === num
      ? state.threadData.root
      : (state.threadData?.replies || []).find((m) => Number(m.seq) === num);
  const fromBoard = state.boardMessages.find((m) => Number(m.seq) === num);
  const fromSplit = (state.splitMessages || []).find((m) => Number(m.seq) === num);
  return fromFeed || fromThread || fromBoard || fromSplit || null;
}

function copyMessageBySeq(seq) {
  const num = Number(seq);
  const msg = findLoadedMessageBySeq(num);
  if (!msg) return showToast(`Message #${num} not loaded`, 'error');
  if (msg.meta?.blind_sealed === true) {
    return showToast('Answer is still sealed — reveal the blind round first', 'info', 2600);
  }
  return copyToClipboard(msg.body || '', `Copied #${num}`);
}

function copyPromptLinkBySeq(seq) {
  const num = Number(seq);
  const msg = findLoadedMessageBySeq(num);
  if (!msg) return showToast(`Message #${num} not loaded`, 'error');
  if (msg.meta?.blind_sealed === true) {
    return showToast('Answer is still sealed — reveal the blind round first', 'info', 2600);
  }
  const url = buildPromptLinkUrl(window.location.origin, {
    prompt: msg.body || '',
    channel: msg.channel || composerChannel(),
    blind: Boolean(msg.meta?.blind_compare || msg.meta?.blind_round),
  });
  if (!url) return showToast('Message has no prompt text to share', 'info', 2400);
  return copyToClipboard(url, 'Copied shareable prompt link');
}

function copyPromptLinkFromDraft() {
  const draft = $('msgInput')?.value || '';
  if (!draft.trim()) {
    showToast('Type a prompt draft in the composer first.', 'info', 2600);
    return false;
  }
  const url = buildPromptLinkUrl(window.location.origin, {
    prompt: draft,
    channel: composerChannel(),
    blind: Boolean(state.blindCompose),
  });
  if (!url) return false;
  return copyToClipboard(url, 'Copied shareable prompt link from draft');
}

function hydratePromptLinkFromUrl() {
  const parsed = parsePromptLinkQuery(window.location.search);
  if (!parsed || !parsed.prompt) return false;

  if (parsed.channel) {
    const wsChs = workspaceChannels().filter((c) => !c.archived);
    const matched =
      wsChs.find((c) => String(c.name || '').toLowerCase() === parsed.channel) ||
      wsChs.find((c) => String(c.display_name || '').toLowerCase() === parsed.channel) ||
      (state.channels || []).find((c) => !c.archived && String(c.name || '').toLowerCase() === parsed.channel);
    if (matched && matched.name && matched.name !== state.channel) {
      selectChannel(matched.name);
    }
  }

  state.blindCompose = Boolean(parsed.blind);
  const box = $('msgInput');
  if (box && !box.disabled) {
    box.value = parsed.prompt;
    syncComposerRows(box, 2, 8);
    persistCurrentDraft(composerChannel());
    updateNotifyBar();
    renderKitchenBarUI();
    box.focus();
  }

  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('prompt');
    url.searchParams.delete('channel');
    url.searchParams.delete('blind');
    const qs = url.searchParams.toString();
    window.history.replaceState(null, '', `${url.pathname}${qs ? `?${qs}` : ''}${url.hash || ''}`);
  } catch {
    /* ignore history errors in sandboxed/non-standard contexts */
  }

  showToast('Loaded shared prompt draft — review and press Send', 'info', 4200);
  return true;
}

function openVisualReplyModal(seq, fallbackTitle = '', fallbackKind = '') {
  const num = Number(seq);
  if (!Number.isFinite(num) || num <= 0) return;
  const msg = findLoadedMessageBySeq(num);
  const title = String(msg?.meta?.visual_title || fallbackTitle || msg?.subject || `Visual reply #${num}`).trim();
  const kind = String(fallbackKind || msg?.meta?.visual_kind || 'Visual').trim();
  const dlg = $('visualDialog');
  const body = $('visualDialogBody');
  if (!dlg || !body) return;
  if ($('visualDialogTitle')) $('visualDialogTitle').textContent = title;
  if ($('visualDialogKind')) $('visualDialogKind').textContent = kind;
  const iframe = document.createElement('iframe');
  iframe.className = 'visual-modal-frame';
  iframe.setAttribute('sandbox', '');
  iframe.src = `/api/messages/${num}/visual`;
  iframe.title = title;
  body.replaceChildren(iframe);
  if (!dlg.open) dlg.showModal();
}

async function jumpToMessageInChannel(seq, channel = null) {
  const num = Number(seq);
  if (channel && state.channel !== 'all' && state.channel !== channel) {
    const prevChannel = composerChannel();
    if (prevChannel && prevChannel !== channel) persistCurrentDraft(prevChannel);
    state.channel = channel;
    switchView('chat');
    restoreChannelDraft(composerChannel());
    await loadMessages();
  } else {
    switchView('chat');
  }
  jumpToMessage(num);
}

function openShortcutsDialog() {
  const dlg = $('shortcutsDialog');
  if (dlg && !dlg.open) dlg.showModal();
}

function applyVersionBadge(version) {
  const clean = String(version || '').replace(/^v/i, '').trim();
  if (!clean) return;
  state.serverVersion = clean;
  const label = `v${clean}`;
  const badge = $('versionBadge');
  if (badge) {
    badge.textContent = label;
    badge.setAttribute('title', `Agent Hub ${label} — About & System Info`);
  }
  const settingsVer = $('settingsAboutVersion');
  if (settingsVer) settingsVer.textContent = label;
}

function renderAboutDialog(info) {
  if (!info || typeof info !== 'object') return;
  const ver = info.version ? `v${String(info.version).replace(/^v/i, '')}` : 'v…';
  const proto = info.protocols || {};
  const counts = info.counts || {};
  const links = info.links || {};

  if ($('aboutVersionPill')) $('aboutVersionPill').textContent = ver;
  if ($('aboutLicenseBadge')) $('aboutLicenseBadge').textContent = info.license || 'MIT';
  if ($('aboutZeroDepsBadge')) $('aboutZeroDepsBadge').classList.toggle('hidden', info.zero_dependencies === false);
  if ($('aboutZeroTelemetryBadge')) $('aboutZeroTelemetryBadge').classList.toggle('hidden', info.zero_telemetry === false);

  if ($('aboutValVersion')) $('aboutValVersion').textContent = ver;
  if ($('aboutValProtocols')) {
    $('aboutValProtocols').textContent = `MCP ${proto.mcp || '2026-07-28'} · ${proto.mcp_apps || 'SEP-1865'} · A2A v${proto.a2a || '1.0'}`;
  }
  if ($('aboutValRuntime')) {
    const plat = info.platform && info.arch ? `${info.platform}/${info.arch}` : info.platform || '';
    $('aboutValRuntime').textContent = [info.node ? `Node ${info.node}` : '', plat].filter(Boolean).join(' · ') || '—';
  }
  if ($('aboutValUptime')) $('aboutValUptime').textContent = formatUptime(info.uptime_sec);
  if ($('aboutValUrl')) {
    $('aboutValUrl').textContent = info.bind && info.port ? `http://${info.bind}:${info.port}` : state.publicConfig.baseUrl || window.location.origin;
  }
  if ($('aboutValDataDir')) $('aboutValDataDir').textContent = info.data_dir || '—';
  if ($('aboutValEcosystem')) {
    const el = $('aboutValEcosystem');
    el.textContent = `${Number(counts.setup_clients || 0)} apps · ${Number(counts.model_presets || 0)} model presets · ${Number(counts.mcp_tools || 0)} MCP tools`;
    el.setAttribute(
      'title',
      `${Number(counts.setup_clients || 0)} setup apps, ${Number(counts.model_presets || 0)} model presets, ${Number(counts.acp_presets || 0)} ACP presets, ${Number(counts.cli_presets || 0)} CLI presets, ${Number(counts.mcp_tools || 0)} MCP tools`,
    );
  }
  if ($('aboutValTotals')) {
    const secretsPart = counts.secrets != null ? ` · ${Number(counts.secrets)} secrets` : '';
    const seqVal = Number(counts.latest_seq ?? state.latestSeq ?? 0);
    $('aboutValTotals').textContent = `${Number(counts.channels || 0)} channels · ${Number(counts.messages || 0)} messages · ${Number(counts.agents || 0)} agents · ${Number(counts.claims || 0)} scopes · ${Number(counts.findings || 0)} ledger items${secretsPart} · Latest seq #${seqVal}`;
  }
  if ($('aboutValSpend')) {
    $('aboutValSpend').textContent = formatCompactSpend(state.usageData);
  }

  const safeHref = (u, fallback) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : fallback);
  if ($('aboutLinkRepo')) $('aboutLinkRepo').href = safeHref(links.repo, 'https://github.com/MythikWolf/agent-hub');
  if ($('aboutLinkReleases')) $('aboutLinkReleases').href = safeHref(links.releases, 'https://github.com/MythikWolf/agent-hub/releases');
  if ($('aboutLinkDocs')) $('aboutLinkDocs').href = safeHref(links.docs, 'https://github.com/MythikWolf/agent-hub/blob/main/docs/STUDIO.md');
}

async function loadAboutInfo({ allowHealthFallback = true } = {}) {
  try {
    const info = await api('/api/about');
    if (info && typeof info === 'object') {
      state.aboutInfo = info;
      applyVersionBadge(info.version);
      if ($('aboutDialog')?.open) renderAboutDialog(info);
      return info;
    }
  } catch {
    if (!allowHealthFallback) return null;
    try {
      const res = await fetch('/health', { credentials: 'same-origin' });
      if (res.ok) {
        const health = await res.json().catch(() => null);
        if (health?.version) applyVersionBadge(health.version);
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

function openFeedbackDialog() {
  closeMobileOverflowMenu();
  closeMobileDrawers();
  openFeedback(state.aboutInfo || { version: state.serverVersion });
}

function openAboutDialog() {
  const dlg = $('aboutDialog');
  if (!dlg) return;
  closeMobileDrawers();
  if ($('settingsDialog')?.open) $('settingsDialog').close();
  if (!state.checkingUpdates) {
    const statusEl = $('aboutUpdateStatus');
    if (statusEl) {
      statusEl.className = 'about-update-status';
      statusEl.textContent = 'Updates are checked only on click — zero background network calls.';
    }
    $('aboutUpdateLink')?.classList.add('hidden');
  }
  if (state.aboutInfo) renderAboutDialog(state.aboutInfo);
  if (!dlg.open) dlg.showModal();
  loadUsageData().catch(() => {});
  loadAboutInfo({ allowHealthFallback: true })
    .then((fresh) => {
      if (fresh && dlg.open) renderAboutDialog(fresh);
    })
    .catch(() => {});
}

function renderUsageTelemetry() {
  const compact = formatCompactSpend(state.usageData);
  if ($('agentsSpendText')) $('agentsSpendText').textContent = compact;
  if ($('aboutValSpend')) $('aboutValSpend').textContent = compact;
  const breakdownHtml = renderSpendBreakdown(state.usageData);
  if ($('agentsSpendBody')) $('agentsSpendBody').innerHTML = breakdownHtml;
  if ($('usageDialog')?.open && $('usageDialogBody')) {
    $('usageDialogBody').innerHTML = breakdownHtml;
  }
  lastKitchenBarHtml = null;
  renderKitchenBarUI();
}

async function loadUsageData() {
  try {
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const data = await api(`/api/usage?workspace_id=${wsQs}`);
    if (data && typeof data === 'object') {
      state.usageData = data;
      renderUsageTelemetry();
      return data;
    }
  } catch {
    /* endpoint optional before backend loads */
  }
  return null;
}

function openUsageDialog() {
  const dlg = $('usageDialog');
  if (!dlg) return;
  closeMobileDrawers();
  if ($('aboutDialog')?.open) $('aboutDialog').close();
  if ($('usageDialogBody')) {
    $('usageDialogBody').innerHTML = renderSpendBreakdown(state.usageData);
  }
  if (!dlg.open) dlg.showModal();
  loadUsageData().catch(() => {});
}

async function checkForAboutUpdates() {
  if (state.checkingUpdates) return;
  const btn = $('checkUpdatesBtn');
  const statusEl = $('aboutUpdateStatus');
  const linkEl = $('aboutUpdateLink');
  state.checkingUpdates = true;
  if (btn) btn.disabled = true;
  if (statusEl) {
    statusEl.className = 'about-update-status';
    statusEl.textContent = 'Checking GitHub Releases…';
  }
  linkEl?.classList.add('hidden');
  try {
    const res = await api('/api/about/check-update');
    if (res?.ok) {
      if (res.update_available && res.latest) {
        if (statusEl) {
          statusEl.className = 'about-update-status is-update';
          statusEl.textContent = `Update available: v${res.latest}`;
        }
        if (linkEl) {
          const href =
            typeof res.release_url === 'string' && /^https:\/\/github\.com\//i.test(res.release_url)
              ? res.release_url
              : 'https://github.com/MythikWolf/agent-hub/releases';
          linkEl.href = href;
          linkEl.textContent = `View v${res.latest} release`;
          linkEl.classList.remove('hidden');
        }
      } else {
        const cur = res.current || state.serverVersion || '';
        if (statusEl) {
          statusEl.className = 'about-update-status is-ok';
          statusEl.textContent = cur ? `You're up to date (v${cur})` : "You're up to date";
        }
      }
    } else if (statusEl) {
      statusEl.className = 'about-update-status is-warn';
      statusEl.textContent = res?.error || 'Could not reach GitHub Releases (offline).';
    }
  } catch (err) {
    if (statusEl) {
      statusEl.className = 'about-update-status is-warn';
      statusEl.textContent = err?.message || 'Could not reach GitHub Releases (offline).';
    }
  } finally {
    state.checkingUpdates = false;
    if (btn) btn.disabled = false;
  }
}

function resetFindingForm() {
  $('newFindingForm').reset();
  if ($('findingEditIdInput')) $('findingEditIdInput').value = '';
  $('findingProjectInput').value = 'general';
  if ($('findingSubmitBtn')) $('findingSubmitBtn').textContent = 'Save Entry';
}

function openEditFindingForm(findingId) {
  const f = state.findings.find((item) => Number(item.id) === Number(findingId));
  if (!f) return;
  if ($('findingEditIdInput')) $('findingEditIdInput').value = String(f.id);
  $('findingTitleInput').value = f.title || '';
  $('findingProjectInput').value = f.project || f.contest || 'general';
  $('findingExtIdInput').value = f.ext_id || '';
  $('findingKindInput').value = f.kind || 'note';
  $('findingSeverityInput').value = f.severity || 'info';
  $('findingStatusInput').value = f.status || 'open';
  if (f.owner) $('findingOwnerSelect').value = f.owner;
  $('findingSummaryInput').value = f.root_cause || '';
  $('findingRefsInput').value = f.prior_art_checked || '';
  $('findingTagsInput').value = Array.isArray(f.tags) ? f.tags.join(', ') : '';
  $('findingNotesInput').value = f.notes || '';
  if ($('findingSubmitBtn')) $('findingSubmitBtn').textContent = 'Update Entry';
  $('newFindingForm').classList.remove('hidden');
  $('newFindingForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('findingTitleInput').focus();
}

let lastChannelListHtml = null;

function renderChannels() {
  recomputeChannelAttention();
  const html = renderChannelList(state);
  if (html !== lastChannelListHtml) {
    lastChannelListHtml = html;
    $('channelList').innerHTML = html;
  }
  syncMarkAllReadBtn();
  updateDocumentTitle();
}

function messageRenderState() {
  const snap = runnerSnapshot();
  return {
    ...state,
    managed: managedAgentStates(),
    liveRuns: Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [],
  };
}

function activeChannelRoster(channel = composerChannel()) {
  const ch = String(channel || '').trim();
  if (state.channelRoster && (!ch || !state.channelRoster.channel || state.channelRoster.channel === ch)) {
    return state.channelRoster;
  }
  if (state.reachability?.channel_roster && (!ch || !state.reachability.channel_roster.channel || state.reachability.channel_roster.channel === ch)) {
    return normalizeChannelRoster(state.reachability.channel_roster, ch);
  }
  return normalizeChannelRoster(null, ch);
}

function syncRoomRosterControls() {
  const bar = $('roomRosterBar');
  const toggle = $('roomRestrictedToggle');
  const hint = $('roomPolicyHint');
  const addBtn = $('roomAddAiBtn');
  const onlyOnlineBtn = $('rosterOnlyOnlineBtn');
  const kickOfflineBtn = $('rosterKickOfflineBtn');
  if (bar) bar.classList.toggle('hidden', Boolean(state.channelRosterUnavailable));
  const ch = composerChannel();
  const chDisplay = channelLabel(ch);
  const roster = activeChannelRoster(ch);
  const buckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
    reachability: state.reachability,
    channel: ch,
    channelRoster: roster,
  });
  const offlineCount = buckets.offlineCount;
  if (toggle) {
    toggle.checked = Boolean(roster.restricted);
    toggle.disabled = Boolean(state.channelRosterBusy);
  }
  if (hint) {
    if (roster.restricted) {
      hint.textContent = `In #${chDisplay} · only invited AIs`;
    } else if (offlineCount > 0) {
      hint.textContent = `In #${chDisplay} · ${buckets.activeInRoomCount} active, ${offlineCount} offline`;
    } else {
      hint.textContent = state.uiMode === 'simple'
        ? `In #${chDisplay} · open to connected AIs`
        : `In #${chDisplay} · connected AIs + invited`;
    }
  }
  if (addBtn) {
    addBtn.title = `Choose AIs to add to #${chDisplay}`;
  }
  if (onlyOnlineBtn) {
    onlyOnlineBtn.disabled = Boolean(state.channelRosterBusy || !ch || ch === 'all');
    onlyOnlineBtn.title = `Invite currently online AIs in #${chDisplay} and switch to Only invited AIs`;
  }
  if (kickOfflineBtn) {
    kickOfflineBtn.classList.toggle('hidden', offlineCount <= 0);
    kickOfflineBtn.textContent = `Kick all offline (${offlineCount})`;
    kickOfflineBtn.disabled = Boolean(state.channelRosterBusy);
    kickOfflineBtn.title = `Kick all ${offlineCount} offline non-invited agents from #${chDisplay}`;
  }
}

let channelMembersReqId = 0;
async function loadChannelMembers(channel = composerChannel()) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!ch || ch === 'all') return null;
  const reqId = ++channelMembersReqId;
  try {
    const ws = encodeURIComponent(state.workspaceId || 'default');
    const data = await api(`/api/channels/${encodeURIComponent(ch)}/members?workspace_id=${ws}`);
    if (reqId !== channelMembersReqId) return null;
    if (data && data.ok !== false) {
      state.channelRoster = normalizeChannelRoster(data, ch);
      state.channelRosterUnavailable = false;
      syncRoomRosterControls();
      renderRoster();
      populateAgentControls();
      updateNotifyBar();
      syncVisibleMessageWakeBars();
      return state.channelRoster;
    }
  } catch (err) {
    if (reqId !== channelMembersReqId) return null;
    if (err?.status === 404) {
      state.channelRosterUnavailable = true;
      syncRoomRosterControls();
    }
  }
  return null;
}

async function setChannelMember(agentId, action, channel = composerChannel(), { triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim().replace(/^@/, '').toLowerCase();
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!cleanId || !ch || ch === 'all') return false;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await api(`/api/channels/${encodeURIComponent(ch)}/members`, {
      method: 'POST',
      body: JSON.stringify({
        agent_id: cleanId,
        action,
        stop_active_run: true,
        workspace_id: state.workspaceId || 'default',
      }),
    });
    const payload = res?.roster && typeof res.roster === 'object' ? { ...res.roster, ...res } : res;
    if (payload && (Array.isArray(payload.members) || Array.isArray(payload.kicked) || typeof payload.restricted === 'boolean')) {
      state.channelRoster = normalizeChannelRoster(payload, ch);
      state.channelRosterUnavailable = false;
    }
    syncRoomRosterControls();
    renderRoster();
    populateAgentControls();
    updateNotifyBar();
    syncVisibleMessageWakeBars();
    Promise.all([loadChannelMembers(ch), loadReachability()]).catch(() => {});
    const chDisplay = channelLabel(ch);
    if (action === 'add') {
      showToast(`Added @${cleanId} to #${chDisplay}`, 'success', 2400);
    } else if (action === 'kick') {
      const verb = state.uiMode === 'simple' ? 'Removed' : 'Kicked';
      showToast(`${verb} @${cleanId} from #${chDisplay}`, 'info', 2600);
    } else {
      showToast(`Reset @${cleanId} in #${chDisplay}`, 'info', 2200);
    }
    return true;
  } catch (err) {
    showToast(err?.message || `Could not update @${cleanId} in #${channelLabel(ch)}`, 'error', 3600);
    return false;
  } finally {
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
  }
}

async function setChannelRestrictedPolicy(restricted, channel = composerChannel()) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!ch || ch === 'all' || state.channelRosterBusy) return false;
  const prevRoster = state.channelRoster;
  const nextRestricted = Boolean(restricted);
  state.channelRosterBusy = true;
  state.channelRoster = normalizeChannelRoster({ ...(activeChannelRoster(ch) || {}), restricted: nextRestricted }, ch);
  syncRoomRosterControls();
  try {
    const res = await api(`/api/channels/${encodeURIComponent(ch)}/members/policy`, {
      method: 'PUT',
      body: JSON.stringify({
        restricted: nextRestricted,
        workspace_id: state.workspaceId || 'default',
      }),
    });
    const payload = res?.roster && typeof res.roster === 'object'
      ? {
          ...res,
          ...res.roster,
          effective_all: Array.isArray(res.effective_all) ? res.effective_all : undefined,
          available: Array.isArray(res.available) ? res.available : undefined,
          offline_count: typeof res.offline_count === 'number' ? res.offline_count : undefined,
        }
      : res;
    if (payload && (typeof payload.restricted === 'boolean' || Array.isArray(payload.members))) {
      state.channelRoster = normalizeChannelRoster(payload, ch);
    }
    const chDisplay = channelLabel(ch);
    showToast(
      nextRestricted
        ? `#${chDisplay} now only reaches invited AIs`
        : `#${chDisplay} is open to connected AIs`,
      'info',
      2600,
    );
    await Promise.all([loadChannelMembers(ch), loadReachability()]).catch(() => {});
    return true;
  } catch (err) {
    state.channelRoster = prevRoster;
    showToast(err?.message || 'Could not update room policy', 'error', 3500);
    return false;
  } finally {
    state.channelRosterBusy = false;
    syncRoomRosterControls();
    renderRoster();
    populateAgentControls();
    updateNotifyBar();
  }
}

async function kickOfflineChannelMembers(channel = composerChannel(), { triggerBtn = null } = {}) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!ch || ch === 'all' || state.channelRosterBusy) return false;
  const beforeBuckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
    reachability: state.reachability,
    channel: ch,
    channelRoster: activeChannelRoster(ch),
  });
  const beforeOffline = beforeBuckets.offlineCount;
  state.channelRosterBusy = true;
  if (triggerBtn) triggerBtn.disabled = true;
  syncRoomRosterControls();
  try {
    const res = await api(`/api/channels/${encodeURIComponent(ch)}/members/kick-offline`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const payload = res?.roster && typeof res.roster === 'object'
      ? {
          ...res,
          ...res.roster,
          effective_all: Array.isArray(res.effective_all) ? res.effective_all : undefined,
          available: Array.isArray(res.available) ? res.available : undefined,
          offline_count: typeof res.offline_count === 'number' ? res.offline_count : undefined,
        }
      : res;
    if (payload && (Array.isArray(payload.members) || Array.isArray(payload.kicked) || typeof payload.restricted === 'boolean')) {
      state.channelRoster = normalizeChannelRoster(payload, ch);
      state.channelRosterUnavailable = false;
    }
    if (res?.reachability && Array.isArray(res.reachability.agents)) {
      state.reachability = res.reachability;
    }
    const afterBuckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
      reachability: state.reachability,
      channel: ch,
      channelRoster: activeChannelRoster(ch),
    });
    if (afterBuckets.offlineCount === 0) state.rosterOfflineSectionOpen = false;
    const chDisplay = channelLabel(ch);
    const newlyKicked = Array.isArray(res?.kicked_offline)
      ? res.kicked_offline.length
      : Array.isArray(res?.newly_kicked)
        ? res.newly_kicked.length
        : beforeOffline > 0
          ? Math.max(0, beforeOffline - afterBuckets.offlineCount)
          : Array.isArray(res?.kicked)
            ? res.kicked.length
            : 0;
    showToast(
      newlyKicked > 0
        ? `Kicked ${newlyKicked} offline ${newlyKicked === 1 ? 'agent' : 'agents'} from #${chDisplay}`
        : `No offline agents to kick in #${chDisplay}`,
      'info',
      2800,
    );
    await Promise.all([loadChannelMembers(ch), loadReachability()]).catch(() => {});
    return true;
  } catch (err) {
    showToast(err?.message || `Could not kick offline agents in #${channelLabel(ch)}`, 'error', 3600);
    return false;
  } finally {
    state.channelRosterBusy = false;
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    syncRoomRosterControls();
    renderRoster();
    populateAgentControls();
    updateNotifyBar();
    syncVisibleMessageWakeBars();
  }
}

async function setChannelOnlyOnline(channel = composerChannel(), { triggerBtn = null } = {}) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!ch || ch === 'all' || state.channelRosterBusy) return false;
  state.channelRosterBusy = true;
  if (triggerBtn) triggerBtn.disabled = true;
  syncRoomRosterControls();
  try {
    const res = await api(`/api/channels/${encodeURIComponent(ch)}/members/only-online`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const payload = res?.roster && typeof res.roster === 'object'
      ? {
          ...res,
          ...res.roster,
          effective_all: Array.isArray(res.effective_all) ? res.effective_all : undefined,
          available: Array.isArray(res.available) ? res.available : undefined,
          offline_count: typeof res.offline_count === 'number' ? res.offline_count : undefined,
        }
      : res;
    if (payload && (typeof payload.restricted === 'boolean' || Array.isArray(payload.members))) {
      state.channelRoster = normalizeChannelRoster(payload, ch);
      state.channelRosterUnavailable = false;
    }
    if (res?.reachability && Array.isArray(res.reachability.agents)) {
      state.reachability = res.reachability;
    }
    state.rosterOfflineSectionOpen = false;
    const invited = Array.isArray(res?.invited) ? res.invited : (state.channelRoster?.members || []);
    const chDisplay = channelLabel(ch);
    showToast(
      invited.length > 0
        ? `#${chDisplay} locked to ${invited.length} online ${invited.length === 1 ? 'AI' : 'AIs'}`
        : `#${chDisplay} set to Only invited AIs`,
      'success',
      2800,
    );
    await Promise.all([loadChannelMembers(ch), loadReachability()]).catch(() => {});
    return true;
  } catch (err) {
    showToast(err?.message || `Could not lock #${channelLabel(ch)} to online AIs`, 'error', 3600);
    return false;
  } finally {
    state.channelRosterBusy = false;
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    syncRoomRosterControls();
    renderRoster();
    populateAgentControls();
    updateNotifyBar();
    syncVisibleMessageWakeBars();
  }
}

async function deleteManagedRunner(agentId, { triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim();
  if (!cleanId) return false;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    await api(`/api/runner/agents/${encodeURIComponent(cleanId)}`, { method: 'DELETE' });
    showToast(`Deleted built-in runner @${cleanId}`, 'info', 2600);
    await Promise.all([
      loadOverview().catch(() => {}),
      loadChannelMembers().catch(() => {}),
      loadReachability().catch(() => {}),
    ]);
    return true;
  } catch (err) {
    showToast(err?.message || `Could not delete @${cleanId}`, 'error', 3600);
    return false;
  } finally {
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
  }
}

function openRoomRoster({ expandAdd = false, expandOffline = false } = {}) {
  closeMobileOverflowMenu();
  if (state.threadData) closeThread();
  if (state.inspectedAgentId) closeKitchenInspector();
  if (state.diffOpen) closeDiffDrawer();
  $('rosterMode')?.classList.remove('hidden');
  if (window.innerWidth <= 1120) {
    openRightDrawer();
  } else {
    setDesktopRosterVisible(true);
  }
  if (expandOffline) {
    state.rosterOfflineSectionOpen = true;
    renderRoster();
    const details = $('rosterOfflineSection');
    if (details) {
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const kickBtn = details.querySelector('[data-kick-offline]');
      if (kickBtn) kickBtn.focus({ preventScroll: true });
    }
    return;
  }
  if (expandAdd) {
    state.rosterAddSectionOpen = true;
    renderRoster();
    const details = $('rosterAddSection');
    if (details) {
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const firstAdd = details.querySelector('[data-add-agent]');
      if (firstAdd) firstAdd.focus({ preventScroll: true });
    } else {
      const connectCta = $('rosterList')?.querySelector('[data-roster-action]');
      if (connectCta) connectCta.focus({ preventScroll: true });
    }
  }
}

function syncAutoWakeRailControls() {
  const bar = $('autoWakeRailBar');
  const toggle = $('autoWakeMasterToggle');
  const hint = $('autoWakeRailHint');
  if (bar) bar.classList.toggle('hidden', Boolean(state.reachabilityUnavailable));
  const enabled = state.reachability?.auto_wake_enabled !== false;
  if (toggle) {
    toggle.checked = enabled;
    toggle.disabled = Boolean(state.autoWakeBusy);
  }
  if (hint) {
    const reachAgents = Array.isArray(state.reachability?.agents) ? state.reachability.agents : [];
    const autoCount = reachAgents.filter((a) => a && a.state === 'auto_wake').length;
    if (!enabled) {
      hint.textContent = 'Off · wake manually on messages';
    } else if (autoCount > 0) {
      hint.textContent = `${autoCount} local ${autoCount === 1 ? 'AI' : 'AIs'} ready on @mention`;
    } else {
      hint.textContent = 'Wakes installed AIs on @mention';
    }
  }
}

let reachabilityReqId = 0;
async function loadReachability({ refreshConfig = false } = {}) {
  const reqId = ++reachabilityReqId;
  const ch = composerChannel();
  try {
    const qs = ch && ch !== 'all' ? `?channel=${encodeURIComponent(ch)}` : '';
    const data = await api(`/api/agents/reachability${qs}`);
    if (reqId !== reachabilityReqId) return null;
    if (data && data.ok !== false && Array.isArray(data.agents)) {
      state.reachability = data;
      state.reachabilityUnavailable = false;
      if (data.channel_roster && (!ch || !data.channel_roster.channel || data.channel_roster.channel === ch)) {
        const prev = state.channelRoster && state.channelRoster.channel === ch ? state.channelRoster : null;
        state.channelRoster = normalizeChannelRoster(
          {
            ...(prev || {}),
            ...data.channel_roster,
            effective_all: Array.isArray(data.channel_roster.effective_all)
              ? data.channel_roster.effective_all
              : prev?.effective_all || null,
            available: Array.isArray(data.channel_roster.available)
              ? data.channel_roster.available
              : prev?.available || null,
            offline_count: typeof data.channel_roster.offline_count === 'number'
              ? data.channel_roster.offline_count
              : prev?.offline_count ?? null,
          },
          ch,
        );
        state.channelRosterUnavailable = false;
      }
      const nextPer = { ...(state.autoWakePerAgent || {}) };
      for (const a of data.agents) {
        if (a?.id && typeof a.auto_wake === 'boolean') {
          nextPer[a.id] = a.auto_wake;
        }
      }
      state.autoWakePerAgent = nextPer;
      if (!state.autoWakeConfigLoaded || refreshConfig) {
        api('/api/auto-wake')
          .then((cfg) => {
            state.autoWakeConfigLoaded = true;
            if (cfg && typeof cfg.per_agent === 'object' && cfg.per_agent) {
              state.autoWakePerAgent = { ...state.autoWakePerAgent, ...cfg.per_agent };
            }
          })
          .catch(() => {});
      }
      syncAutoWakeRailControls();
      renderRoster();
      updateNotifyBar();
      syncVisibleMessageWakeBars();
      scheduleWakeNudges();
      return data;
    }
  } catch (err) {
    if (reqId !== reachabilityReqId) return null;
    if (err?.status === 404) {
      state.reachabilityUnavailable = true;
      syncAutoWakeRailControls();
    }
  }
  return null;
}

async function updateAutoWakeConfig(patch, { silentToast = false } = {}) {
  if (state.autoWakeBusy) return false;
  const prevReach = state.reachability;
  const prevPer = { ...(state.autoWakePerAgent || {}) };
  state.autoWakeBusy = true;
  if (state.reachability && typeof patch.enabled === 'boolean') {
    state.reachability = { ...state.reachability, auto_wake_enabled: patch.enabled };
  }
  if (patch.per_agent && typeof patch.per_agent === 'object') {
    state.autoWakePerAgent = { ...prevPer, ...patch.per_agent };
  }
  syncAutoWakeRailControls();
  let ok = false;
  try {
    const res = await api('/api/auto-wake', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    state.autoWakeConfigLoaded = true;
    if (res && typeof res.per_agent === 'object' && res.per_agent) {
      state.autoWakePerAgent = { ...res.per_agent };
    }
    if (!silentToast && typeof patch.enabled === 'boolean') {
      showToast(patch.enabled ? 'Auto-Wake enabled for idle AIs' : 'Auto-Wake paused', 'info', 2200);
    }
    ok = true;
    await loadReachability({ refreshConfig: true });
  } catch (err) {
    state.reachability = prevReach;
    state.autoWakePerAgent = prevPer;
    showToast(err?.message || 'Could not update Auto-Wake settings', 'error', 3500);
  } finally {
    state.autoWakeBusy = false;
    lastRosterHtml = null;
    syncAutoWakeRailControls();
    renderRoster();
    updateNotifyBar();
  }
  return ok;
}

function syncMessageWakeBar(seq) {
  const seqNum = Number(seq);
  if (!seqNum) return;
  const listEl = $('messageList');
  if (!listEl) return;
  const row = listEl.querySelector(`.msg-row[data-seq="${seqNum}"]`);
  if (!row) return;
  const msg = state.messages.find((m) => Number(m.seq) === seqNum);
  if (!msg || msg.deleted_at) return;

  const rs = messageRenderState();
  const stripHtml = renderMessageWakeStrip(msg, rs);
  const { nudgeTargets } = computeMessageWakeState(msg, rs);

  const content = row.querySelector('.msg-content');
  if (content) {
    const existing = content.querySelector('.msg-wake-strip');
    if (stripHtml) {
      if (existing) {
        existing.outerHTML = stripHtml;
      } else {
        const footer = content.querySelector('.msg-footer');
        if (footer) footer.insertAdjacentHTML('beforebegin', stripHtml);
        else content.insertAdjacentHTML('beforeend', stripHtml);
      }
    } else if (existing) {
      existing.remove();
    }
  }

  const actions = row.querySelector('.msg-actions');
  if (actions) {
    actions.querySelectorAll('.msg-act-wake').forEach((el) => el.remove());
    if (nudgeTargets.length) {
      const ch = msg.channel || '';
      const btns = nudgeTargets
        .map(
          (aid) =>
            `<button type="button" class="msg-act-btn msg-act-wake" data-wake-agent="${escHtml(aid)}" data-wake-seq="${seqNum}" data-wake-channel="${escHtml(ch)}" title="Wake @${escHtml(aid)} now">${iconSvg('zap')}<span>Wake @${escHtml(aid)} now</span></button>`,
        )
        .join('');
      actions.insertAdjacentHTML('afterbegin', btns);
    }
  }
}

function syncVisibleMessageWakeBars() {
  if (state.view !== 'chat') return;
  const recent = (state.messages || []).slice(-25);
  for (const m of recent) {
    if (m && m.seq && !m.deleted_at) syncMessageWakeBar(m.seq);
  }
}

let wakeNudgeTimer = null;
function scheduleWakeNudges() {
  clearTimeout(wakeNudgeTimer);
  wakeNudgeTimer = null;
  if (state.view !== 'chat' || !state.messages.length) return;
  const now = Date.now();
  const humanLower = String(state.publicConfig.defaultHuman || 'human').toLowerCase();
  const actorLower = String(state.currentSender || '').toLowerCase();
  const managed = managedAgentStates();
  let minWait = Infinity;
  for (const m of state.messages.slice(-20)) {
    if (!m || m.deleted_at || !m.seq) continue;
    const senderLower = String(m.sender || '').toLowerCase();
    if (senderLower !== humanLower && (!actorLower || senderLower !== actorLower)) continue;
    const createdMs = Date.parse(m.created_at || '');
    if (Number.isNaN(createdMs)) continue;
    const age = now - createdMs;
    if (age >= 6100) continue;
    const targets = extractWakeableMentions(m, {
      reachability: state.reachability,
      managed,
      defaultHuman: state.publicConfig.defaultHuman || 'human',
    });
    if (!targets.length) continue;
    const wait = Math.max(150, 6150 - age);
    if (wait < minWait) minWait = wait;
  }
  if (Number.isFinite(minWait)) {
    wakeNudgeTimer = setTimeout(() => {
      syncVisibleMessageWakeBars();
      scheduleWakeNudges();
    }, minWait);
  }
}

function clearWakeStatusForAgent(agentId, channel = '', upToSeq = Infinity, { deferPaint = false } = {}) {
  const target = String(agentId || '').trim().toLowerCase();
  if (!target) return;
  const touchedSeqs = [];
  for (const [seq, byAgent] of state.wakeStatusBySeq.entries()) {
    if (seq >= upToSeq) continue;
    const entry = byAgent.get(target);
    if (!entry) continue;
    if (channel && entry.channel && entry.channel !== channel) continue;
    byAgent.delete(target);
    touchedSeqs.push(seq);
    if (byAgent.size === 0) state.wakeStatusBySeq.delete(seq);
  }
  if (deferPaint) {
    for (const seq of touchedSeqs) scheduleSseBurstPaint({ wakeBarSeq: seq });
    return;
  }
  for (const seq of touchedSeqs) syncMessageWakeBar(seq);
  // Also refresh recent human messages in that channel so any 6s nudge button clears immediately.
  for (const m of state.messages.slice(-20)) {
    if (!m || !m.seq || m.deleted_at) continue;
    if (channel && m.channel && m.channel !== channel) continue;
    if (Number(m.seq) < upToSeq) syncMessageWakeBar(m.seq);
  }
}

function handleAutoWakeStatus(payload, { deferPaint = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  const agent = String(payload.agent || '').trim();
  if (!agent) return;
  const agentLow = agent.toLowerCase();
  const phase = String(payload.phase || '').trim().toLowerCase();
  const seq = Number(payload.seq || 0);
  if (!seq) {
    if (phase === 'done' || phase === 'failed') loadReachability().catch(() => {});
    return;
  }
  const byAgent = state.wakeStatusBySeq.get(seq) || new Map();
  if (phase === 'cancelled' || phase === 'done') {
    byAgent.delete(agentLow);
    if (byAgent.size === 0) state.wakeStatusBySeq.delete(seq);
  } else if (['grace', 'waking', 'failed', 'blocked'].includes(phase)) {
    byAgent.set(agentLow, {
      agent,
      channel: String(payload.channel || state.channel || ''),
      seq,
      phase,
      grace_ms: Number(payload.grace_ms || 0),
      reason: String(payload.reason || ''),
      updatedAt: Date.now(),
    });
    state.wakeStatusBySeq.set(seq, byAgent);
  }
  if (deferPaint) scheduleSseBurstPaint({ wakeBarSeq: seq });
  else syncMessageWakeBar(seq);
  if (phase === 'done' || phase === 'failed') {
    loadReachability().catch(() => {});
  }
}

async function wakeAgentNow(agentId, { channel = '', seq = 0, text = '', triggerBtn = null, silentToast = false } = {}) {
  const cleanId = String(agentId || '').trim();
  if (!cleanId) return;
  const targetChannel = channel || composerChannel();
  let targetSeq = Number(seq) || 0;
  let targetText = String(text || '').trim();
  if (!targetSeq && !targetText) {
    const low = cleanId.toLowerCase();
    const recentMention = [...(state.messages || [])]
      .reverse()
      .find((m) => {
        if (!m || m.deleted_at) return false;
        if (targetChannel && targetChannel !== 'all' && m.channel !== targetChannel) return false;
        return extractWakeableMentions(m, {
          reachability: state.reachability,
          managed: managedAgentStates(),
          defaultHuman: state.publicConfig.defaultHuman || 'human',
        }).some((id) => id.toLowerCase() === low);
      });
    if (recentMention) {
      targetSeq = Number(recentMention.seq);
      targetText = String(recentMention.body || '');
    }
  } else if (targetSeq && !targetText) {
    const msgObj = (state.messages || []).find((m) => Number(m.seq) === targetSeq);
    if (msgObj?.body) targetText = String(msgObj.body);
  }

  const prevLabel = triggerBtn ? triggerBtn.innerHTML : null;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Waking…';
  }
  if (targetSeq) {
    handleAutoWakeStatus({ agent: cleanId, channel: targetChannel, seq: targetSeq, phase: 'waking' });
  }
  try {
    await api(`/api/agents/${encodeURIComponent(cleanId)}/wake`, {
      method: 'POST',
      body: JSON.stringify({
        channel: targetChannel,
        ...(targetSeq ? { seq: targetSeq } : {}),
        ...(targetText ? { text: targetText } : {}),
      }),
    });
    if (!silentToast) showToast(`Waking @${cleanId}…`, 'info', 2200);
    loadReachability().catch(() => {});
  } catch (err) {
    const reason = err?.message || 'Wake request failed';
    if (targetSeq) {
      handleAutoWakeStatus({ agent: cleanId, channel: targetChannel, seq: targetSeq, phase: 'failed', reason });
    }
    showToast(reason, 'error', 4000);
  } finally {
    if (triggerBtn && triggerBtn.isConnected) {
      triggerBtn.disabled = false;
      if (prevLabel != null) triggerBtn.innerHTML = prevLabel;
    }
  }
}

async function enableAutoWakeForAgent(agentId, { channel = '', seq = 0, triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim().replace(/^@/, '');
  if (!cleanId) return;
  const targetChannel = channel || composerChannel();
  const targetSeq = Number(seq) || 0;
  const prevLabel = triggerBtn ? triggerBtn.innerHTML : null;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Enabling…';
  }
  try {
    let basePerAgent = { ...(state.autoWakePerAgent || {}) };
    if (!state.autoWakeConfigLoaded) {
      const cfg = await api('/api/auto-wake').catch(() => null);
      if (cfg && typeof cfg.per_agent === 'object' && cfg.per_agent) {
        basePerAgent = { ...basePerAgent, ...cfg.per_agent };
      }
    }
    const nextPerAgent = { ...basePerAgent, [cleanId]: true };
    const updated = await updateAutoWakeConfig({ enabled: true, per_agent: nextPerAgent }, { silentToast: true });
    if (!updated) return;
    showToast(`Auto-Wake enabled for @${cleanId}`, 'success', 2800);
    await wakeAgentNow(cleanId, { channel: targetChannel, seq: targetSeq, silentToast: true });
  } finally {
    if (triggerBtn && triggerBtn.isConnected) {
      triggerBtn.disabled = false;
      if (prevLabel != null) triggerBtn.innerHTML = prevLabel;
    }
  }
}

let lastRosterHtml = null;

function renderRoster() {
  const ch = composerChannel();
  const chDisplay = channelLabel(ch);
  const managed = managedAgentStates();
  const roster = activeChannelRoster(ch);
  const buckets = computeRoomRosterBuckets(state.agents, managed, state.publicConfig.defaultHuman, {
    reachability: state.reachability,
    channel: ch,
    channelRoster: roster,
  });
  const html = renderRosterList(state.agents, managed, state.publicConfig.defaultHuman, {
    uiMode: state.uiMode,
    reachability: state.reachability,
    channel: ch,
    channelLabel: chDisplay,
    channelRoster: roster,
    addSectionOpen: state.rosterAddSectionOpen,
    offlineSectionOpen: state.rosterOfflineSectionOpen,
    buckets,
  });
  const rosterEl = $('rosterList');
  if (rosterEl && html !== lastRosterHtml) {
    lastRosterHtml = html;
    rosterEl.innerHTML = html;
  }
  syncAutoWakeRailControls();
  syncRoomRosterControls();
  renderRoomIndicators();
  updateNotifyBar();
  const activeCount = buckets.activeInRoomCount;
  const offlineCount = buckets.offlineCount;
  $('onlineCountPill').textContent = String(activeCount);
  const rosterToggleBtn = $('rosterToggleBtn');
  if (rosterToggleBtn) {
    rosterToggleBtn.title = `${activeCount} active ${activeCount === 1 ? 'AI' : 'AIs'} in #${chDisplay}${offlineCount > 0 ? ` · ${offlineCount} offline` : ''} — show or hide room roster`;
  }
  const titleEl = $('rosterPanelTitle');
  if (titleEl) {
    titleEl.textContent = `In #${chDisplay}`;
  }
  if (activeCount === 0 && offlineCount === 0) {
    $('rosterSummary').textContent = buckets.notInRoomCount > 0
      ? `No AIs in #${chDisplay} · ${buckets.notInRoomCount} ready to add`
      : 'No AIs connected yet';
  } else if (buckets.restricted) {
    $('rosterSummary').textContent = `${activeCount} invited in #${chDisplay}`;
  } else if (offlineCount > 0) {
    $('rosterSummary').textContent = `${activeCount} active · ${offlineCount} offline`;
  } else if (buckets.notInRoomCount > 0) {
    $('rosterSummary').textContent = `${activeCount} active · ${buckets.notInRoomCount} ready to add`;
  } else {
    $('rosterSummary').textContent = `${activeCount} ${activeCount === 1 ? 'AI' : 'AIs'} active in #${chDisplay}`;
  }
}

function renderMessages({ stickToBottom = false } = {}) {
  const pane = $('viewChat');
  const nearBottom = stickToBottom || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;

  // The quick start replaces only the stock first-run greeting. Preserve custom
  // welcome messages, search results, pinned instructions and active threads.
  const feed = state.messages.filter((m) => !(
    m.seq === 1 && m.sender === 'system' && m.subject === 'Welcome to Agent Hub' &&
    m.body?.startsWith('Your private room for chatting with your AI tools is ready.') &&
    !m.pinned && !m.edited_at && !m.reply_count && !state.search.trim() &&
    !state.pinnedOnly && !state.mentionsOnly && (!state.kindFilter || state.kindFilter === 'all')
  ));
  $('messageList').innerHTML = feed.length || !isFirstRunRoom() ? renderMessageFeed(feed, messageRenderState()) : '';
  renderPlaybookStrip();
  $('loadOlderWrap').classList.toggle('hidden', !state.hasMoreMessages || state.messages.length === 0);
  $('feedStats').textContent = `${feed.length} shown`;
  renderLiveRuns();
  scheduleWakeNudges();
  if (state.speakingSeq != null) syncReadAloudUI();
  if (state.findInThread?.open) applyFindInThreadHighlights({ scroll: false });

  if (nearBottom) {
    pane.scrollTop = pane.scrollHeight;
    state.unreadBelow = 0;
    $('jumpBottomBtn').classList.add('hidden');
  }
}

function isFirstRunRoom() {
  const hasFilters = Boolean(
    state.search.trim() || state.pinnedOnly || state.mentionsOnly || (state.kindFilter && state.kindFilter !== 'all'),
  );
  if (state.view !== 'chat' || hasFilters) return false;
  const nonSystemCount = (state.messages || []).filter((m) => m && m.sender !== 'system' && !m.deleted_at).length;
  return nonSystemCount === 0;
}

function renderPlaybookStrip() {
  const strip = $('playbookStrip');
  if (!strip) return;
  const show = isFirstRunRoom();
  strip.classList.toggle('hidden', !show);
  if (show) {
    const isSimple = state.uiMode === 'simple';
    const missionHtml = renderMissionCard({
      runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
      playbooksOpen: state.missionPlaybooksOpen,
      uiMode: state.uiMode,
    });
    const playbooksHtml = state.missionPlaybooksOpen
      ? `<div id="missionPlaybooksWrap" class="mission-playbooks-wrap">
          <div class="playbook-strip-head">
            <h3>${iconSvg('sparkles')}<span>${isSimple ? 'Starter Prompts' : 'Starter Prompts & Coding Playbooks'}</span></h3>
            <span class="mono-meta">${isSimple ? '1-click prompts' : '1-click templates'}</span>
          </div>
          ${renderPlaybookCards({ mode: state.uiMode })}
        </div>`
      : '';
    strip.innerHTML = missionHtml + playbooksHtml;
  } else if (strip.innerHTML) {
    strip.innerHTML = '';
  }
}

function syncClaimsViewToggle() {
  const mode = state.claimsViewMode || 'list';
  const isList = mode === 'list';
  const isKanban = mode === 'kanban';
  const isWorktrees = mode === 'worktrees';
  $('claimViewListBtn')?.classList.toggle('active', isList);
  $('claimViewListBtn')?.setAttribute('aria-pressed', String(isList));
  $('claimViewKanbanBtn')?.classList.toggle('active', isKanban);
  $('claimViewKanbanBtn')?.setAttribute('aria-pressed', String(isKanban));
  $('claimViewWorktreesBtn')?.classList.toggle('active', isWorktrees);
  $('claimViewWorktreesBtn')?.setAttribute('aria-pressed', String(isWorktrees));

  $('claimsFilterControls')?.classList.toggle('hidden', isWorktrees);
  $('toggleClaimFormBtn')?.classList.toggle('hidden', isWorktrees);
  $('refreshWorktreesBtn')?.classList.toggle('hidden', !isWorktrees);
  $('toggleWorktreeFormBtn')?.classList.toggle('hidden', !isWorktrees);
  if (isWorktrees) {
    $('newClaimForm')?.classList.add('hidden');
  } else {
    $('newWorktreeForm')?.classList.add('hidden');
  }
}

function setClaimsViewMode(mode) {
  const next = ['list', 'kanban', 'worktrees'].includes(mode) ? mode : 'list';
  state.claimsViewMode = next;
  try {
    localStorage.setItem('ahub_claims_view', next);
  } catch {
    /* ignore */
  }
  syncClaimsViewToggle();
  if (next === 'worktrees') {
    loadWorktrees();
    return;
  }
  if (next === 'kanban' && $('claimStatusFilter')?.value === 'active') {
    $('claimStatusFilter').value = 'all';
    loadClaims();
    return;
  }
  renderClaims();
}

async function loadWorktrees() {
  state.worktreesLoading = true;
  if (state.view === 'claims' && state.claimsViewMode === 'worktrees') renderClaims();
  try {
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const data = await api(`/api/worktrees?workspace_id=${wsQs}`);
    state.worktreesIsGit = data?.is_git !== false;
    state.worktreesRepoRoot = String(data?.repo_root || '');
    state.worktrees = Array.isArray(data?.worktrees) ? data.worktrees : [];
    if (
      state.selectedWorktreeDiffId &&
      !state.worktrees.some((w) => String(w.id || w.slug || w.name || w.branch || w.path || '') === state.selectedWorktreeDiffId)
    ) {
      state.selectedWorktreeDiffId = null;
      state.selectedWorktreeDiff = null;
    }
  } catch (err) {
    state.worktrees = [];
    state.worktreesIsGit = false;
    if (err?.status && err.status !== 404) showToast(err.message, 'error');
  } finally {
    state.worktreesLoading = false;
    if (state.view === 'claims' && state.claimsViewMode === 'worktrees') renderClaims();
  }
}

function renderClaims() {
  syncClaimsViewToggle();
  if (state.claimsViewMode === 'worktrees') {
    const q = state.search.trim().toLowerCase();
    const visibleWorktrees = q
      ? state.worktrees.filter((w) =>
          `${w.id || ''} ${w.branch || ''} ${w.agent || ''} ${w.path || ''} ${w.head || ''}`.toLowerCase().includes(q),
        )
      : state.worktrees;
    if (!state.worktreesIsGit) {
      $('claimsCount').textContent = 'Not a git repo';
    } else {
      const managedCount = visibleWorktrees.filter((w) => w && !w.is_main).length;
      $('claimsCount').textContent = `${managedCount} ${managedCount === 1 ? 'worktree' : 'worktrees'}`;
    }
    $('claimsList').innerHTML = renderWorktreesList({
      isGit: state.worktreesIsGit,
      repoRoot: state.worktreesRepoRoot,
      worktrees: visibleWorktrees,
      selectedDiffId: state.selectedWorktreeDiffId,
      selectedDiff: state.selectedWorktreeDiff,
      conflictError: state.worktreeConflict,
      loading: state.worktreesLoading,
    });
    return;
  }
  const readyCount = state.claims.filter((c) => state.readyClaimKeys.has(c.scope_key) || c.is_ready === true).length;
  const baseCount = `${state.claims.length} ${state.claims.length === 1 ? 'scope' : 'scopes'}`;
  $('claimsCount').textContent = readyCount > 0 ? `${baseCount} · ${readyCount} ready` : baseCount;
  if (state.claimsViewMode === 'kanban') {
    $('claimsList').innerHTML = renderScopesKanban(state.claims, state.readyClaimKeys, {
      releasedExpanded: state.kanbanReleasedExpanded,
    });
  } else {
    $('claimsList').innerHTML = renderClaimsList(state.claims, state.readyClaimKeys);
  }
}

async function renewClaimLease(claimId, btn = null) {
  const id = String(claimId || '').trim();
  if (!id) return;
  if (btn) btn.disabled = true;
  try {
    const res = await api(`/api/claims/${encodeURIComponent(id)}/renew`, {
      method: 'POST',
      body: JSON.stringify({ ttl_minutes: 60 }),
    });
    const updated = res?.claim || null;
    if (updated) {
      const idx = state.claims.findIndex(
        (c) => String(c.id) === String(updated.id) || (updated.scope_key && c.scope_key === updated.scope_key),
      );
      if (idx >= 0) {
        state.claims[idx] = { ...state.claims[idx], ...updated };
        renderClaims();
      }
    }
    const label = updated?.target || updated?.scope_key || `scope #${id}`;
    showToast(`Lease renewed +60m for ${label}`, 'success', 2600);
    await Promise.all([loadClaims(), loadOverview(), loadAttention()]);
  } catch (err) {
    showToast(err?.message || 'Could not renew lease', 'error');
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

async function handleRunClaimWorktree(claimId, btn = null) {
  const id = String(claimId || '').trim();
  if (!id) return;
  const prevHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Starting…';
  }
  try {
    const channel = state.channel && state.channel !== 'all' ? state.channel : defaultChannelForWorkspace();
    const res = await runClaimInWorktree(id, { channel, workspace_id: state.workspaceId || 'default' });
    const updated = res?.claim || null;
    if (updated) {
      const idx = state.claims.findIndex(
        (c) => String(c.id) === String(updated.id) || (updated.scope_key && c.scope_key === updated.scope_key),
      );
      if (idx >= 0) {
        state.claims[idx] = { ...state.claims[idx], ...updated };
        renderClaims();
      }
    }
    const agentHandle = String(updated?.owner || res?.worktree?.agent || '').trim();
    const toastMsg = res?.bootstrapped
      ? agentHandle
        ? `Worktree created & @${agentHandle} started`
        : 'Worktree created & agent started'
      : agentHandle
        ? `Worktree ready for @${agentHandle}`
        : 'Worktree created for scope';
    showToast(toastMsg, 'success', 3400);
    await Promise.all([
      loadClaims(),
      loadWorktrees().catch(() => {}),
      loadOverview().catch(() => {}),
      loadNeedsYou().catch(() => {}),
    ]);
  } catch (err) {
    showToast(err?.message || 'Could not start worktree for scope', 'error', 4500);
  } finally {
    if (btn && btn.isConnected) {
      btn.disabled = false;
      if (prevHtml) btn.innerHTML = prevHtml;
    }
  }
}

async function moveClaimStatus(scopeKey, nextStatus) {
  const key = String(scopeKey || '').trim();
  const targetStatus = String(nextStatus || '').trim().toLowerCase();
  if (!key || !['active', 'blocked', 'done', 'released'].includes(targetStatus)) return;
  const existing = state.claims.find((c) => c.scope_key === key);
  const prevStatus = existing ? existing.status : null;
  if (prevStatus === targetStatus) return;

  // Optimistic update for responsive Kanban DnD & keyboard transitions
  if (existing) {
    existing.status = targetStatus;
    if (targetStatus === 'released') state.kanbanReleasedExpanded = true;
    renderClaims();
  }
  try {
    await api('/api/claims/release', {
      method: 'POST',
      body: JSON.stringify({ scope_key: key, status: targetStatus }),
    });
    showToast(`Scope marked ${targetStatus}`, 'success', 2000);
    await Promise.all([loadClaims(), loadOverview(), loadAttention()]);
  } catch (err) {
    if (existing && prevStatus) {
      existing.status = prevStatus;
      renderClaims();
    }
    showToast(err.message, 'error');
  }
}

// ---------- v2.0 Swarm Radar, Attention Inbox, MCP Inspector, Sound, Diff Chips & Playbooks ----------

function syncSoundToggleBtn() {
  const on = isSoundEnabled();
  const btn = $('soundToggleBtn');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(on));
  btn.classList.toggle('active-toggle', on);
  btn.title = on
    ? 'Audio cues ON (Ctrl+Shift+M) — click to mute'
    : 'Audio cues OFF (Ctrl+Shift+M) — click to enable micro-chimes';
  const icon = $('soundToggleIcon');
  if (icon) icon.innerHTML = iconSvg(on ? 'volume' : 'volumeOff');
  const mobLabel = $('mobileSoundLabel');
  if (mobLabel) mobLabel.textContent = on ? 'Audio cues: ON' : 'Audio cues: OFF';
}

function toggleSoundCues() {
  const next = setSoundEnabled(!isSoundEnabled());
  syncSoundToggleBtn();
  if (next) playCue('done', { force: true });
  showToast(next ? 'Audio cues enabled' : 'Audio cues muted', next ? 'success' : 'info', 2000);
}

function renderAttention() {
  updateDocumentTitle();
  const slot = $('attentionStrip');
  if (!slot) return;
  // Hide Attention strip on Command Board where Needs You owns attention
  if (state.view === 'board') {
    slot.innerHTML = '';
    slot.classList.add('hidden');
    return;
  }
  const html = renderAttentionStrip(state.attention, { expanded: state.attentionExpanded });
  slot.innerHTML = html;
  slot.classList.toggle('hidden', !html);
}

async function markAttentionRead() {
  const actor = state.currentSender || state.publicConfig.defaultHuman || 'human';
  const payload = {
    agent: actor,
    workspace_id: state.workspaceId || 'default',
  };
  try {
    const res = await api('/api/attention/read', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.attentionExpanded = false;
    if (res && typeof res.count === 'number') {
      state.attention = res;
      renderAttention();
    } else if (res?.attention && typeof res.attention.count === 'number') {
      state.attention = res.attention;
      renderAttention();
    } else {
      await loadAttention();
    }
    showToast('Attention items marked read', 'success', 2000);
  } catch (err) {
    showToast(err.message || 'Could not clear attention items', 'error');
  }
}

async function loadAttention() {
  const actor = state.currentSender || state.publicConfig.defaultHuman || 'human';
  const qs = new URLSearchParams({ agent: actor, workspace_id: state.workspaceId || 'default' });
  try {
    const data = await api(`/api/attention?${qs.toString()}`);
    if (data && typeof data === 'object') {
      state.attention = data;
      renderAttention();
    }
  } catch {
    // Graceful no-op if backend endpoint unavailable
  }
}

// ---------- v3.4.0 Unified "Needs You" Inbox, Controlled Relay Gate & Compare Winner ----------

function activeChannelObject() {
  if (state.view !== 'chat' || !state.channel || state.channel === 'all') return null;
  return state.channels.find((c) => c.name === state.channel) || null;
}

function syncRelayModeBtn() {
  const btn = $('relayModeBtn');
  const label = $('relayModeLabel');
  const mobBtn = $('mobileRelayModeBtn');
  const mobLabel = $('mobileRelayModeLabel');
  const ch = activeChannelObject();
  const visible = !isTeammateSession() && Boolean(ch);
  const mode = String(ch?.relay_mode || ch?.meta?.relay_mode || 'auto').toLowerCase() === 'review' ? 'review' : 'auto';
  const isReview = mode === 'review';
  const text = isReview ? 'Relay: Review' : 'Relay: Auto';
  if (btn) {
    btn.classList.toggle('hidden', !visible);
    btn.classList.toggle('is-review', isReview);
    btn.setAttribute('aria-pressed', String(isReview));
    btn.title = isReview
      ? `Relay gate ON for #${channelLabel(ch)} — agent-to-agent relays wait for your approval`
      : `Relay gate AUTO for #${channelLabel(ch)} — click to require review before forwarding`;
  }
  if (label) label.textContent = text;
  if (mobBtn) mobBtn.classList.toggle('hidden', !visible);
  if (mobLabel) mobLabel.textContent = text;
}

async function toggleActiveChannelRelayMode() {
  const ch = activeChannelObject();
  if (!ch) return;
  const cur = String(ch.relay_mode || ch.meta?.relay_mode || 'auto').toLowerCase() === 'review' ? 'review' : 'auto';
  const next = cur === 'review' ? 'auto' : 'review';
  const btn = $('relayModeBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await setChannelRelayMode(ch.name, next);
    const applied = String(res?.relay_mode || next).toLowerCase() === 'review' ? 'review' : 'auto';
    ch.relay_mode = applied;
    syncRelayModeBtn();
    showToast(
      applied === 'review'
        ? `#${channelLabel(ch)} relay mode: Review before forwarding`
        : `#${channelLabel(ch)} relay mode: Auto`,
      'success',
      2400,
    );
    loadNeedsYou().catch(() => {});
  } catch (err) {
    showToast(err?.message || 'Could not update relay mode', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function computeNeedsYouCount(data) {
  if (!data || typeof data !== 'object') return 0;
  if (typeof data.total_count === 'number' && Number.isFinite(data.total_count)) {
    return Math.max(0, data.total_count);
  }
  return (
    (Array.isArray(data.computer_approvals) ? data.computer_approvals.length : 0) +
    (Array.isArray(data.pending_relays) ? data.pending_relays.length : 0) +
    (Array.isArray(data.pending_approvals) ? data.pending_approvals.length : 0) +
    (Array.isArray(data.paused_agents) ? data.paused_agents.length : 0) +
    (Array.isArray(data.expiring_leases) ? data.expiring_leases.length : 0) +
    (Array.isArray(data.ready_blind_rounds) ? data.ready_blind_rounds.length : 0) +
    (Array.isArray(data.unmerged_worktrees) ? data.unmerged_worktrees.length : 0)
  );
}

function renderNeedsYouPill() {
  const total = computeNeedsYouCount(state.needsYou);
  const btn = $('needsYouBtn');
  const txt = $('needsYouText');
  const badge = $('needsYouCountBadge');
  const show = !isTeammateSession() && total > 0;
  if (btn) {
    btn.classList.toggle('hidden', !show);
    btn.classList.toggle('has-items', show);
  }
  if (txt) txt.textContent = `Needs you · ${total}`;
  if (badge) badge.textContent = String(total);
}

function preserveRelayTextareaFocus(container, renderFn) {
  if (!container) return;
  const active = document.activeElement;
  const focusedRelayId =
    active && container.contains(active) && active.matches?.('[data-relay-edit-input]')
      ? active.dataset.relayEditInput
      : null;
  const selStart = focusedRelayId != null ? active.selectionStart : null;
  const selEnd = focusedRelayId != null ? active.selectionEnd : null;
  renderFn();
  if (focusedRelayId != null) {
    const nextTa = container.querySelector(`[data-relay-edit-input="${CSS.escape(focusedRelayId)}"]`);
    if (nextTa) {
      nextTa.focus();
      if (selStart != null && selEnd != null) {
        try {
          nextTa.setSelectionRange(selStart, selEnd);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

function renderNeedsYouDrawerUI() {
  const dlg = $('needsYouDrawer');
  const body = $('needsYouBody');
  if (!dlg?.open || !body) return;
  preserveRelayTextareaFocus(body, () => {
    body.innerHTML = renderNeedsYouDrawer(state.needsYou || {}, {
      drafts: state.relayDrafts,
      busyIds: state.needsYouBusy,
      usageWindows: isTeammateSession() ? null : state.usageWindows,
    });
  });
}

async function loadUsageWindows() {
  if (isTeammateSession()) return null;
  try {
    const data = await getUsageWindows({ workspace_id: state.workspaceId || 'default' });
    if (data && data.ok !== false) {
      state.usageWindows = data;
      renderNeedsYouDrawerUI();
      return data;
    }
  } catch {
    // Graceful no-op if endpoint unavailable
  }
  return null;
}

async function loadComputerUseStatus() {
  if (isTeammateSession()) return null;
  try {
    const data = await getComputerUseStatus();
    if (data && data.ok !== false) {
      state.computerStatus = data;
      if ($('settingsDialog')?.open && state.settingsTab === 'safety') {
        renderSettingsModal();
      }
      return data;
    }
  } catch {
    // Graceful no-op if endpoint unavailable
  }
  return null;
}

async function handleToggleComputerUse(nextEnabled, { requireApprovalForRead } = {}) {
  if (isTeammateSession() || state.computerBusy) return;
  const enabled = Boolean(nextEnabled);
  const reqRead =
    typeof requireApprovalForRead === 'boolean'
      ? requireApprovalForRead
      : state.computerStatus?.requireApprovalForRead !== false;
  state.computerBusy = true;
  if (!enabled) state.needsYouBusy.add('computer:killswitch');
  renderNeedsYouDrawerUI();
  if ($('settingsDialog')?.open) renderSettingsModal();
  try {
    const res = await toggleComputerUse({ enabled, requireApprovalForRead: reqRead });
    if (res && res.ok !== false) {
      state.computerStatus = res;
    } else {
      state.computerStatus = { ...(state.computerStatus || {}), enabled, requireApprovalForRead: reqRead };
    }
    showToast(
      enabled ? 'Computer Use enabled (approval-gated)' : 'Computer Use disabled (Kill-Switch active)',
      enabled ? 'success' : 'info',
      3000,
    );
    await loadNeedsYou();
  } catch (err) {
    showToast(err?.message || 'Could not update Computer Use setting', 'error');
  } finally {
    state.computerBusy = false;
    state.needsYouBusy.delete('computer:killswitch');
    renderNeedsYouDrawerUI();
    if ($('settingsDialog')?.open) renderSettingsModal();
  }
}

async function handleDecideComputerApproval(id, decision) {
  if (isTeammateSession()) return;
  const apId = String(id || '').trim();
  if (!apId) return;
  const verb = String(decision || '').toLowerCase() === 'approve' ? 'approve' : 'deny';
  state.needsYouBusy.add(`computer:${apId}`);
  renderNeedsYouDrawerUI();
  try {
    await decideComputerApproval(apId, { decision: verb });
    showToast(
      verb === 'approve' ? 'Computer action approved' : 'Computer action denied',
      verb === 'approve' ? 'success' : 'info',
      2400,
    );
    await Promise.all([loadNeedsYou(), loadComputerUseStatus()]);
  } catch (err) {
    showToast(err?.message || 'Could not resolve computer approval', 'error');
  } finally {
    state.needsYouBusy.delete(`computer:${apId}`);
    renderNeedsYouDrawerUI();
  }
}

async function handleExportComputerAudit() {
  if (isTeammateSession() || state.computerExporting) return;
  state.computerExporting = true;
  if ($('settingsDialog')?.open) renderSettingsModal();
  try {
    const res = await getComputerAudit();
    const entries = Array.isArray(res?.entries) ? res.entries : [];
    const verified = res?.verified !== false;
    state.computerAuditVerified = verified;
    if (state.computerStatus) {
      state.computerStatus = {
        ...state.computerStatus,
        auditCount: Number(res?.count ?? entries.length),
        auditRootHash: res?.root_hash ?? state.computerStatus.auditRootHash ?? '',
      };
    }
    const payload = JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        verified,
        count: Number(res?.count ?? entries.length),
        root_hash: res?.root_hash || '',
        entries,
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = 'agent-hub-computer-audit.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    showToast(
      `Exported ${entries.length} computer audit ${entries.length === 1 ? 'entry' : 'entries'}${verified ? ' (SHA-256 verified)' : ''}`,
      'success',
      3000,
    );
  } catch (err) {
    showToast(err?.message || 'Could not export Computer Use audit log', 'error');
  } finally {
    state.computerExporting = false;
    if ($('settingsDialog')?.open) renderSettingsModal();
  }
}

function renderInlineRelayBannerUI() {
  const slot = $('relayGateBanner');
  if (!slot) return;
  if (state.view !== 'chat') {
    slot.innerHTML = '';
    slot.classList.add('hidden');
    return;
  }
  const html = renderInlineRelayCards(state.pendingRelays, {
    channel: state.channel,
    drafts: state.relayDrafts,
    busyIds: state.needsYouBusy,
  });
  if (!html) {
    slot.innerHTML = '';
    slot.classList.add('hidden');
    return;
  }
  slot.classList.remove('hidden');
  preserveRelayTextareaFocus(slot, () => {
    slot.innerHTML = html;
  });
}

async function loadNeedsYou() {
  if (isTeammateSession()) return;
  const wsId = state.workspaceId || 'default';
  try {
    const data = await getNeedsYou({ workspace_id: wsId });
    if (data && typeof data === 'object') {
      state.needsYou = data;
      if (Array.isArray(data.pending_relays)) {
        state.pendingRelays = data.pending_relays;
      } else {
        const relRes = await getPendingRelays({ workspace_id: wsId }).catch(() => null);
        if (Array.isArray(relRes?.relays)) state.pendingRelays = relRes.relays;
      }
      if (!Array.isArray(data.computer_approvals)) {
        const compRes = await getComputerApprovals().catch(() => null);
        if (Array.isArray(compRes?.approvals)) {
          state.needsYou = { ...data, computer_approvals: compRes.approvals };
        }
      }
      renderNeedsYouPill();
      renderNeedsYouDrawerUI();
      renderInlineRelayBannerUI();
    }
  } catch {
    // Graceful no-op if backend endpoint unavailable
  }
}

function openNeedsYouDrawer() {
  if (isTeammateSession()) return;
  const dlg = $('needsYouDrawer');
  if (!dlg) return;
  if (!dlg.open) dlg.showModal();
  renderNeedsYouPill();
  renderNeedsYouDrawerUI();
  loadNeedsYou().catch(() => {});
  loadUsageWindows().catch(() => {});
}

async function handleApproveRelay(relayId, cardEl = null) {
  const id = String(relayId || '').trim();
  if (!id) return;
  const ta = cardEl?.querySelector?.('[data-relay-edit-input]') || null;
  const editedBody = ta ? ta.value : state.relayDrafts.has(id) ? state.relayDrafts.get(id) : undefined;
  state.needsYouBusy.add(`relay:${id}`);
  renderInlineRelayBannerUI();
  renderNeedsYouDrawerUI();
  try {
    await approveRelay(id, editedBody);
    state.relayDrafts.delete(id);
    showToast('Relay approved and forwarded', 'success', 2400);
    await loadNeedsYou();
  } catch (err) {
    showToast(err?.message || 'Could not approve relay', 'error');
  } finally {
    state.needsYouBusy.delete(`relay:${id}`);
    renderInlineRelayBannerUI();
    renderNeedsYouDrawerUI();
  }
}

async function handleDropRelay(relayId) {
  const id = String(relayId || '').trim();
  if (!id) return;
  state.needsYouBusy.add(`relay:${id}`);
  renderInlineRelayBannerUI();
  renderNeedsYouDrawerUI();
  try {
    await dropRelay(id);
    state.relayDrafts.delete(id);
    showToast('Pending relay dropped', 'info', 2200);
    await loadNeedsYou();
  } catch (err) {
    showToast(err?.message || 'Could not drop relay', 'error');
  } finally {
    state.needsYouBusy.delete(`relay:${id}`);
    renderInlineRelayBannerUI();
    renderNeedsYouDrawerUI();
  }
}

async function handleNeedsYouToolApproval(id, decision) {
  const apId = String(id || '').trim();
  if (!apId) return;
  const actor = state.currentSender || state.publicConfig.defaultHuman || 'human';
  state.needsYouBusy.add(`approval:${apId}`);
  renderNeedsYouDrawerUI();
  try {
    await api(`/api/runner/approvals/${encodeURIComponent(apId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision: decision === 'deny' ? 'deny' : 'allow', message: '', by: actor }),
    });
    showToast(decision === 'deny' ? 'Tool approval denied' : 'Tool approved', decision === 'deny' ? 'info' : 'success', 2200);
    await Promise.all([loadNeedsYou(), loadAttention()]);
  } catch (err) {
    showToast(err?.message || 'Could not resolve tool approval', 'error');
  } finally {
    state.needsYouBusy.delete(`approval:${apId}`);
    renderNeedsYouDrawerUI();
  }
}

async function handleResumePausedAgent({ agent, channel = '', seq = '', reason = '' }) {
  const agentId = String(agent || '').trim();
  if (!agentId) return;
  const targetChannel = String(channel || composerChannel() || 'general').trim();
  const seqNum = Number(seq || 0);
  state.needsYouBusy.add(`resume:${agentId}`);
  renderNeedsYouDrawerUI();
  try {
    if (reason === 'hop_ceiling' || seqNum > 0) {
      await resumeHopCeiling({ channel: targetChannel, seq: seqNum, agent: agentId });
      showToast(`Resumed @${agentId} in #${channelLabel(targetChannel)}`, 'success', 2400);
    } else {
      await api(`/api/agents/${encodeURIComponent(agentId)}/wake`, {
        method: 'POST',
        body: JSON.stringify({ channel: targetChannel }),
      });
      showToast(`Woke @${agentId} in #${channelLabel(targetChannel)}`, 'success', 2400);
    }
    await loadNeedsYou();
  } catch (err) {
    showToast(err?.message || `Could not resume @${agentId}`, 'error');
  } finally {
    state.needsYouBusy.delete(`resume:${agentId}`);
    renderNeedsYouDrawerUI();
  }
}

async function handleReleaseAgentLeases(agentId, leaseKeysCsv = '') {
  const owner = String(agentId || '').trim();
  if (!owner) return;
  state.needsYouBusy.add(`release-leases:${owner}`);
  renderNeedsYouDrawerUI();
  try {
    let keys = String(leaseKeysCsv || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!keys.length) {
      const wsId = state.workspaceId || 'default';
      const res = await api(`/api/claims?status=active&workspace_id=${encodeURIComponent(wsId)}`).catch(() => null);
      keys = (res?.claims || [])
        .filter((c) => String(c.owner || '').toLowerCase() === owner.toLowerCase() && c.scope_key)
        .map((c) => c.scope_key);
    }
    if (!keys.length) {
      showToast(`No active leases found for @${owner}`, 'info', 2200);
      return;
    }
    await Promise.all(
      keys.map((scope_key) =>
        api('/api/claims/release', {
          method: 'POST',
          body: JSON.stringify({ scope_key, status: 'released' }),
        }),
      ),
    );
    showToast(`Released ${keys.length} ${keys.length === 1 ? 'lease' : 'leases'} held by @${owner}`, 'success', 2600);
    await Promise.all([loadNeedsYou(), loadClaims(), loadOverview(), loadAttention()]);
  } catch (err) {
    showToast(err?.message || 'Could not release agent leases', 'error');
  } finally {
    state.needsYouBusy.delete(`release-leases:${owner}`);
    renderNeedsYouDrawerUI();
  }
}

async function handleOpenWorktreeDiffFromNeedsYou(wtId) {
  const id = String(wtId || '').trim();
  if (!id) return;
  $('needsYouDrawer')?.close();
  if (state.uiMode === 'simple') applyWorkspaceMode('full', { persist: true, silent: true });
  state.claimsViewMode = 'worktrees';
  switchView('claims');
  syncClaimsViewToggle();
  await loadWorktrees();
  try {
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const res = await api(`/api/worktrees/${encodeURIComponent(id)}/diff?workspace_id=${wsQs}`);
    state.selectedWorktreeDiffId = id;
    state.selectedWorktreeDiff = res;
    renderClaims();
  } catch (err) {
    showToast(err?.message || 'Could not load worktree diff', 'error');
  }
}

function handlePickCompareWinner(winner, rootSeq, thread = state.threadData) {
  if (!thread || thread.root.seq !== rootSeq) return;
  if (!winner && reviewAnswers(thread).length < 2) {
    showToast('Refresh to check for available answers.', 'info');
    return;
  }
  const fromLibrary = $('threadsDialog').open;
  const sender = state.currentSender || state.publicConfig.defaultHuman || 'human';
  const workspace = state.workspaceId;
  openAnswerReview({
    thread: structuredClone(thread), winner, sender, notify: showToast, room: channelLabel(thread.root.channel),
    current: () => workspace === state.workspaceId &&
      (fromLibrary ? $('threadsDialog').open && !isTeammateSession() : state.threadData?.root?.seq === rootSeq) &&
      sender === (state.currentSender || state.publicConfig.defaultHuman || 'human'),
  });
}

function bindNeedsYouAndRelayEvents() {
  $('needsYouBtn')?.addEventListener('click', openNeedsYouDrawer);
  $('closeNeedsYouBtn')?.addEventListener('click', () => $('needsYouDrawer')?.close());
  $('refreshNeedsYouBtn')?.addEventListener('click', () => {
    loadNeedsYou();
    loadUsageWindows();
  });
  $('needsYouDrawer')?.addEventListener('click', (e) => {
    if (e.target === $('needsYouDrawer')) $('needsYouDrawer').close();
  });
  $('relayModeBtn')?.addEventListener('click', toggleActiveChannelRelayMode);

  const handleRelayInput = (e) => {
    const ta = e.target.closest?.('[data-relay-edit-input]');
    if (!ta) return;
    state.relayDrafts.set(String(ta.dataset.relayEditInput), ta.value);
  };
  $('relayGateBanner')?.addEventListener('input', handleRelayInput);
  $('needsYouBody')?.addEventListener('input', handleRelayInput);

  const handleRelayClick = async (e) => {
    const approveBtn = e.target.closest('[data-approve-relay]');
    if (approveBtn) {
      await handleApproveRelay(approveBtn.dataset.approveRelay, approveBtn.closest('.relay-gate-card'));
      return true;
    }
    const dropBtn = e.target.closest('[data-drop-relay]');
    if (dropBtn) {
      await handleDropRelay(dropBtn.dataset.dropRelay);
      return true;
    }
    return false;
  };

  $('relayGateBanner')?.addEventListener('click', async (e) => {
    await handleRelayClick(e);
  });

  $('needsYouBody')?.addEventListener('click', async (e) => {
    if (await handleRelayClick(e)) return;

    const compApproveBtn = e.target.closest('[data-computer-approve]');
    if (compApproveBtn) {
      await handleDecideComputerApproval(compApproveBtn.dataset.computerApprove, 'approve');
      return;
    }

    const compDenyBtn = e.target.closest('[data-computer-deny]');
    if (compDenyBtn) {
      await handleDecideComputerApproval(compDenyBtn.dataset.computerDeny, 'deny');
      return;
    }

    if (e.target.closest('[data-computer-killswitch]')) {
      await handleToggleComputerUse(false);
      return;
    }

    const apToolBtn = e.target.closest('[data-ny-approve-tool], [data-ny-deny-tool]');
    if (apToolBtn) {
      const id = apToolBtn.dataset.nyApproveTool || apToolBtn.dataset.nyDenyTool;
      const decision = apToolBtn.dataset.decision || (apToolBtn.dataset.nyDenyTool ? 'deny' : 'allow');
      await handleNeedsYouToolApproval(id, decision);
      return;
    }

    const resumeBtn = e.target.closest('[data-resume-hop]');
    if (resumeBtn) {
      await handleResumePausedAgent({
        agent: resumeBtn.dataset.resumeHop,
        channel: resumeBtn.dataset.resumeChannel || '',
        seq: resumeBtn.dataset.resumeSeq || '',
        reason: resumeBtn.dataset.resumeReason || '',
      });
      return;
    }

    const relLeasesBtn = e.target.closest('[data-release-agent-leases]');
    if (relLeasesBtn) {
      await handleReleaseAgentLeases(relLeasesBtn.dataset.releaseAgentLeases, relLeasesBtn.dataset.leaseKeys || '');
      return;
    }

    const revealBtn = e.target.closest('[data-reveal-blind]');
    if (revealBtn) {
      await revealBlindRound(revealBtn.dataset.revealBlind, revealBtn);
      await loadNeedsYou();
      return;
    }

    const renewBtn = e.target.closest('[data-renew-claim]');
    if (renewBtn) {
      await renewClaimLease(renewBtn.dataset.renewClaim, renewBtn);
      await loadNeedsYou();
      return;
    }

    const releaseClaimBtn = e.target.closest('[data-ny-release-claim]');
    if (releaseClaimBtn) {
      await moveClaimStatus(releaseClaimBtn.dataset.nyReleaseClaim, 'released');
      await loadNeedsYou();
      return;
    }

    const wtDiffBtn = e.target.closest('[data-open-wt-diff]');
    if (wtDiffBtn) {
      await handleOpenWorktreeDiffFromNeedsYou(wtDiffBtn.dataset.openWtDiff);
    }
  });
}

function syncInspectorPill() {
  const pill = $('inspectorCountPill');
  if (!pill) return;
  const count = state.mcpTraces.length;
  pill.textContent = String(count);
  pill.classList.toggle('hidden', count === 0);
}

function renderInspector() {
  const body = $('inspectorBody');
  if (!body) return;
  const activeEl = document.activeElement;
  const restoreQueryFocus = Boolean(activeEl && body.contains(activeEl) && activeEl.matches?.('[data-trace-query]'));
  const selStart = restoreQueryFocus ? activeEl.selectionStart : null;
  const selEnd = restoreQueryFocus ? activeEl.selectionEnd : null;

  body.innerHTML = renderMcpInspector(state.mcpTraces, state.mcpTraceFilter);

  if (restoreQueryFocus) {
    const nextInput = body.querySelector('[data-trace-query]');
    if (nextInput) {
      nextInput.focus();
      if (selStart != null && selEnd != null) {
        try {
          nextInput.setSelectionRange(selStart, selEnd);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

async function loadMcpTraces() {
  if (isTeammateSession()) return;
  try {
    const data = await api('/api/mcp/traces?limit=200');
    if (Array.isArray(data?.traces)) {
      state.mcpTraces = data.traces.slice(-500);
      syncInspectorPill();
      if ($('inspectorDialog')?.open) renderInspector();
    }
  } catch {
    // Graceful no-op if backend endpoint unavailable
  }
}

function openInspectorDialog() {
  if (isTeammateSession()) return;
  const dlg = $('inspectorDialog');
  if (!dlg) return;
  syncLatestSeqDisplays();
  renderInspector();
  if (!dlg.open) dlg.showModal();
  loadMcpTraces();
}

function toggleInspectorDialog() {
  if (state.uiMode === 'simple') return;
  const dlg = $('inspectorDialog');
  if (!dlg) return;
  if (dlg.open) dlg.close();
  else openInspectorDialog();
}

function renderRadar() {
  if (state.view !== 'radar') return;
  const container = $('viewRadar');
  if (!container) return;
  const radarState = {
    ...state,
    managed: managedAgentStates(),
    claims: state.boardClaims.length ? state.boardClaims : state.claims,
  };
  container.innerHTML = renderSwarmGraph(radarState);
  bindSwarmGraphEvents(container, {
    onSelectAgent(agentId) {
      state.radarFilterAgent = agentId || 'all';
    },
    onInspectAgent(agentId) {
      if (agentId && state.agents.some((a) => a.id === agentId)) {
        openKitchenInspector(agentId);
      }
    },
    onMentionAgent(agentId) {
      if (!agentId) return;
      switchView('chat');
      const box = $('msgInput');
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${agentId} `;
      syncComposerRows(box, 2, 8);
      persistCurrentDraft();
      updateNotifyBar();
      renderKitchenBarUI();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    },
    onConnect() {
      openConnectDialog();
    },
    onJumpSeq(seq, ch) {
      jumpToMessageInChannel(seq, ch || null);
    },
  });
}

async function loadRadarData() {
  try {
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const [claimsRes, msgsRes] = await Promise.all([
      api(`/api/claims?status=all&workspace_id=${wsQs}`),
      api(`/api/messages?limit=60&mark_read=false&workspace_id=${wsQs}`),
    ]);
    state.boardClaims = claimsRes.claims || [];
    state.boardMessages = msgsRes.messages || [];
  } catch {
    /* keep existing snapshot */
  }
  renderRadar();
}

function openPlaybooksDialog() {
  const dlg = $('playbooksDialog');
  const body = $('playbooksModalBody');
  if (!dlg || !body) return;
  if ($('playbooksTitle')) {
    $('playbooksTitle').textContent = state.uiMode === 'simple' ? 'Starter Prompts' : 'Starter Prompts & Playbooks';
  }
  body.innerHTML = renderPlaybookCards({ mode: state.uiMode });
  if (!dlg.open) dlg.showModal();
}

function launchPlaybook(playbookId) {
  const allTemplates = [...EVERYDAY_STARTERS, ...PLAYBOOK_TEMPLATES];
  const pb = allTemplates.find((p) => p.id === playbookId);
  if (!pb) return;
  if ($('playbooksDialog')?.open) $('playbooksDialog').close();
  switchView('chat');
  const box = $('msgInput');
  box.value = pb.prompt;
  if ($('kindSelect') && pb.kind) $('kindSelect').value = pb.kind;
  if ($('subjectInput')) $('subjectInput').value = pb.subject || '';
  if (state.uiMode === 'full' && (pb.subject || (pb.kind && pb.kind !== 'chat'))) {
    setComposerOptionsOpen(true);
  }
  syncComposerRows(box, 2, 8);
  persistCurrentDraft();
  updateNotifyBar();
  renderKitchenBarUI();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  showToast(`Loaded prompt: ${pb.title}`, 'success', 2400);
}

function renderDiffChipsBar() {
  const bar = $('diffChipsBar');
  if (!bar) return;
  if (!state.diffChips.length) {
    bar.innerHTML = '';
    bar.classList.add('hidden');
    return;
  }
  const chipsHtml = state.diffChips
    .map((chip) => {
      const ref = `${chip.file}:L${chip.line}`;
      const note = chip.comment ? `<span class="diff-chip-comment" title="${escHtml(chip.comment)}">${escHtml(chip.comment)}</span>` : '';
      return `<span class="diff-chip">
        <button type="button" class="diff-chip-ref" data-open-file="${escHtml(ref)}" title="Open ${escHtml(ref)} in editor">${escHtml(ref)}</button>
        ${note}
        <button type="button" class="diff-chip-remove" data-remove-diff-chip="${escHtml(chip.id)}" aria-label="Remove ${escHtml(ref)} review chip">&times;</button>
      </span>`;
    })
    .join('');
  const clearBtn = state.diffChips.length > 1
    ? `<button type="button" class="btn-secondary btn-xs" data-clear-diff-chips="1">Clear</button>`
    : '';
  bar.innerHTML = `<span class="diff-chips-head">Review chips</span><div class="diff-chips-list">${chipsHtml}</div>${clearBtn}`;
  bar.classList.remove('hidden');
}

function attachDiffChip({ file, line, lineText = '', comment = '' } = {}) {
  if (!file || !(Number(line) > 0)) return;
  const chip = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    file: String(file),
    line: Number(line),
    lineText: String(lineText || '').trim(),
    comment: String(comment || '').trim(),
  };
  state.diffChips.push(chip);
  renderDiffChipsBar();
  showToast(`Attached ${chip.file}:L${chip.line} (${state.diffChips.length} in composer)`, 'success', 2400);
}

async function openFileInEditor(fileSpec) {
  const raw = String(fileSpec || '').trim();
  if (!raw) return;
  const lineMatch = /^(.*?):(?:L)?(\d+)(?::\d+)?$/i.exec(raw);
  const file = lineMatch && lineMatch[1] ? lineMatch[1] : raw;
  const line = lineMatch ? Number(lineMatch[2]) : null;
  try {
    const res = await api('/api/open-file', {
      method: 'POST',
      body: JSON.stringify({
        file,
        path: file,
        ...(line ? { line } : {}),
        workspace_id: state.workspaceId || 'default',
      }),
    });
    showToast(`Opened ${file}${line ? `:${line}` : ''}${res?.editor ? ` in ${res.editor}` : ''}`, 'success', 2200);
  } catch {
    await copyToClipboard(raw, `Copied ${raw}`);
  }
}

async function decideProposal(seq, decision, note = '', cardEl = null) {
  const numSeq = Number(seq);
  if (!(numSeq > 0) || !decision) return;
  const buttons = cardEl ? [...cardEl.querySelectorAll('[data-decide-seq]')] : [];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const res = await api(`/api/messages/${numSeq}/decide`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        note: String(note || '').trim(),
        agent: state.currentSender || state.publicConfig.defaultHuman || 'human',
      }),
    });
    if (res?.message) {
      const idx = state.messages.findIndex((m) => m.seq === numSeq);
      if (idx !== -1) state.messages[idx] = res.message;
      const bIdx = state.boardMessages.findIndex((m) => m.seq === numSeq);
      if (bIdx !== -1) state.boardMessages[bIdx] = res.message;
      renderMessages({ stickToBottom: false });
      if (state.view === 'radar') renderRadar();
      if (state.view === 'board') renderBoard();
      if (state.threadSeq && (state.threadSeq === numSeq || state.threadData?.replies?.some((r) => r.seq === numSeq))) {
        openThread(state.threadSeq, { refresh: true });
      }
    }
    playCue('done');
    showToast(`Proposal #${numSeq} ${String(decision).replace(/_/g, ' ')}`, 'success', 2600);
    loadAttention();
  } catch (err) {
    showToast(err.message, 'error');
    buttons.forEach((b) => { if (b.isConnected) b.disabled = false; });
  }
}

function clearRevealedSecrets(secretName = null) {
  if (secretName != null) {
    const cur = state.revealedSecrets.get(secretName);
    if (cur?.timerId) clearTimeout(cur.timerId);
    state.revealedSecrets.delete(secretName);
    return;
  }
  for (const entry of state.revealedSecrets.values()) {
    if (entry?.timerId) clearTimeout(entry.timerId);
  }
  state.revealedSecrets.clear();
}

function syncLedgerTabUi() {
  const tab = state.ledgerTab || 'findings';
  document.querySelectorAll('[data-ledger-tab]').forEach((btn) => {
    const active = btn.dataset.ledgerTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('ledgerFindingsFilters')?.classList.toggle('hidden', tab !== 'findings');
  $('toggleFindingFormBtn')?.classList.toggle('hidden', tab !== 'findings');
  $('ledgerAddMemoryBtn')?.classList.toggle('hidden', tab !== 'memory');
  $('ledgerAddSecretBtn')?.classList.toggle('hidden', tab !== 'secrets');
  if (tab !== 'findings') $('newFindingForm')?.classList.add('hidden');
  if (tab !== 'secrets') {
    $('newSecretForm')?.classList.add('hidden');
    clearRevealedSecrets();
  }
  if ($('ledgerFindingsBadge')) $('ledgerFindingsBadge').textContent = String(state.findings.length);
  if ($('ledgerMemoryBadge')) $('ledgerMemoryBadge').textContent = String(state.ledgerMemory.length);
  if ($('ledgerHandoffsBadge')) $('ledgerHandoffsBadge').textContent = String(state.ledgerHandoffs.length);
  if ($('ledgerSecretsBadge')) $('ledgerSecretsBadge').textContent = String(state.ledgerSecrets.length);
}

function setLedgerTab(tab) {
  const next = ['findings', 'memory', 'handoffs', 'secrets'].includes(tab) ? tab : 'findings';
  state.ledgerTab = next;
  syncLedgerTabUi();
  if (next === 'findings') renderFindings();
  else if (next === 'memory') loadLedgerMemory();
  else if (next === 'secrets') loadLedgerSecrets();
  else loadLedgerHandoffs();
}

function renderFindings() {
  syncLedgerTabUi();
  const tab = state.ledgerTab || 'findings';
  if (tab === 'memory') {
    $('findingCount').textContent = `${state.ledgerMemory.length} ${state.ledgerMemory.length === 1 ? 'note' : 'notes'}`;
    $('findingsList').innerHTML = renderLedgerMemoryList(state.ledgerMemory);
    return;
  }
  if (tab === 'handoffs') {
    $('findingCount').textContent = `${state.ledgerHandoffs.length} ${state.ledgerHandoffs.length === 1 ? 'handoff' : 'handoffs'}`;
    $('findingsList').innerHTML = renderLedgerHandoffsList(state.ledgerHandoffs, state);
    return;
  }
  if (tab === 'secrets') {
    const q = state.search.trim().toLowerCase();
    const visible = q
      ? state.ledgerSecrets.filter((s) =>
          `${s.name || ''} ${s.description || ''} ${(s.allowed_agents || []).join(' ')}`.toLowerCase().includes(q),
        )
      : state.ledgerSecrets;
    $('findingCount').textContent = `${visible.length} ${visible.length === 1 ? 'secret' : 'secrets'}`;
    $('findingsList').innerHTML = renderLedgerSecretsList(visible, { revealed: state.revealedSecrets });
    return;
  }
  const isSimple = state.uiMode === 'simple';
  $('findingCount').textContent = `${state.findings.length} ${state.findings.length === 1 ? (isSimple ? 'note' : 'entry') : isSimple ? 'notes' : 'entries'}`;
  $('findingsList').innerHTML = renderFindingsList(state.findings, state.publicConfig.labels, { uiMode: state.uiMode });
}

// ---------- v3.0 Resizable Panel, Split View, Git Diff, Terminal, Prompt Queue, Automations & Turn Actions ----------

function isCompareThreadWide() {
  if (!state.threadData) return false;
  const agents = getCompareTargets(state.threadData.root);
  return agents.length >= 2 && state.threadCompareMode !== 'linear';
}

function applyRightPanelWidth({ expand = false, customWidth = null } = {}) {
  const shell = $('appShell');
  if (!shell) return;
  const isWide = Boolean(expand || state.diffOpen || isCompareThreadWide());
  shell.classList.toggle('right-is-wide', isWide);
  if (window.innerWidth <= 1120) {
    document.documentElement.style.removeProperty('--right-w');
    return;
  }
  const maxAllowed = Math.max(360, Math.min(820, window.innerWidth - 480));
  if (customWidth != null) {
    const px = Math.max(260, Math.min(maxAllowed, Math.round(customWidth)));
    document.documentElement.style.setProperty('--right-w', `${px}px`);
    return;
  }
  if (isWide) {
    const target = Math.max(state.rightPanelWidth, Math.min(680, maxAllowed));
    document.documentElement.style.setProperty('--right-w', `${target}px`);
  } else {
    document.documentElement.style.setProperty('--right-w', `${Math.max(260, Math.min(maxAllowed, state.rightPanelWidth))}px`);
  }
}

function initRightPanelSplitter() {
  const handle = $('rightSplitter');
  if (!handle) return;
  applyRightPanelWidth();
  let dragging = false;
  let startX = 0;
  let startW = 296;

  handle.addEventListener('pointerdown', (e) => {
    if (window.innerWidth <= 1120) return;
    dragging = true;
    startX = e.clientX;
    startW = $('rightPanel')?.getBoundingClientRect().width || state.rightPanelWidth || 296;
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('is-resizing-panel');
    e.preventDefault();
  });

  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = startX - e.clientX;
    applyRightPanelWidth({ customWidth: startW + dx });
  });

  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing-panel');
    try {
      handle.releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
    const w = $('rightPanel')?.getBoundingClientRect().width;
    if (w && !state.diffOpen && !isCompareThreadWide()) {
      state.rightPanelWidth = saveRightPanelWidth(window.localStorage, w);
    }
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('dblclick', () => {
    state.rightPanelWidth = saveRightPanelWidth(window.localStorage, 296);
    applyRightPanelWidth();
  });
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.key === 'ArrowLeft' ? 24 : -24;
      state.rightPanelWidth = saveRightPanelWidth(window.localStorage, state.rightPanelWidth + delta);
      applyRightPanelWidth({ customWidth: state.rightPanelWidth });
    }
  });
}

function recomputeChannelAttention() {
  const next = Object.create(null);
  const rank = { approval: 4, error: 3, running: 2, done: 1 };
  const setStatus = (ch, st) => {
    if (!ch || ch === 'all') return;
    if (!next[ch] || rank[st] > rank[next[ch]]) next[ch] = st;
  };
  const snap = runnerSnapshot();
  for (const ap of snap.approvals || []) {
    const run = (snap.live || []).find((r) => r.run_id === ap.run_id);
    setStatus(run?.channel || ap.channel, 'approval');
  }
  for (const r of snap.live || []) {
    setStatus(r.channel, r.status === 'awaiting_approval' ? 'approval' : 'running');
  }
  for (const prop of state.attention?.proposals || []) {
    setStatus(prop.channel, 'approval');
  }
  for (const a of snap.agents || []) {
    if (a.state?.budget_paused || a.state?.status === 'budget_paused' || a.state?.status === 'error') {
      const ch = composerChannel();
      if (ch) setStatus(ch, 'error');
    }
  }
  for (const [ch, count] of Object.entries(state.unreadByChannel || {})) {
    if (Number(count) > 0 && ch !== state.channel) setStatus(ch, 'done');
  }
  state.channelAttention = next;
}

function jumpToNextBlocked() {
  const target = getNextBlockedTarget(state.lastBlockedId);
  if (target) {
    state.lastBlockedId = target.id;
    if (target.kind === 'approval') {
      jumpToApprovalById(target.id);
      return true;
    }
    if (target.channel) {
      selectChannel(target.channel);
      switchView('chat');
      return true;
    }
  }
  const props = Array.isArray(state.attention?.proposals) ? state.attention.proposals : [];
  if (props.length) {
    const p = props[0];
    state.lastBlockedId = `prop:${p.seq}`;
    jumpToMessageInChannel(Number(p.seq), p.channel || null);
    return true;
  }
  showToast('No waiting approvals or blocked agents right now.', 'info', 2200);
  return false;
}

function activeGitRepo() {
  return typeof state.diffSelectedRepo === 'string' ? state.diffSelectedRepo.trim() : '';
}

function activeGitQueryParams(extra = {}) {
  const qs = new URLSearchParams();
  const ch = composerChannel();
  if (ch && ch !== 'all') qs.set('channel', ch);
  if (state.workspaceId) qs.set('workspace', state.workspaceId);
  const repo = extra.repo !== undefined ? extra.repo : activeGitRepo();
  if (repo != null && String(repo).trim() !== '') qs.set('repo', String(repo).trim());
  for (const [k, v] of Object.entries(extra)) {
    if (k === 'repo') continue;
    if (v != null && v !== '') qs.set(k, String(v));
  }
  return qs;
}

async function loadWorkspaceRepos() {
  if (state.uiMode === 'simple' || isTeammateSession()) {
    state.workspaceRepos = [];
    state.diffSelectedRepo = '';
    return [];
  }
  const workspace = state.workspaceId;
  const current = () => workspace === state.workspaceId && state.uiMode !== 'simple' && !isTeammateSession();
  try {
    const res = await getWorkspaceRepos({ workspace });
    if (!current()) return [];
    const repos = Array.isArray(res?.repos) ? res.repos : [];
    state.workspaceRepos = repos;
    if (repos.length > 1) {
      const repoVal = (r) => String(r?.relPath ?? r?.id ?? r?.name ?? '').trim();
      const valid = repos.some((r) => repoVal(r) === state.diffSelectedRepo);
      if (!valid) {
        const rootRepo = repos.find((r) => r?.isRoot) || repos[0];
        state.diffSelectedRepo = repoVal(rootRepo);
      }
    } else {
      state.diffSelectedRepo = '';
    }
  } catch {
    if (!current()) return [];
    state.workspaceRepos = [];
  }
  renderWorkspaceGitBar();
  return state.workspaceRepos;
}

async function loadProjectConfig() {
  if (state.uiMode === 'simple' || isTeammateSession()) {
    state.projectConfig = null;
    return null;
  }
  try {
    const res = await getProjectConfig({ workspace: state.workspaceId });
    state.projectConfig = res && typeof res === 'object' ? res : { ok: false, found: false, scripts: [] };
  } catch {
    state.projectConfig = { ok: false, found: false, scripts: [] };
  }
  if (state.diffOpen || state.splitMode === 'diff') renderDiffDrawerUI();
  if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
  return state.projectConfig;
}

async function handleProjectScriptClick(e) {
  const previewBtn = e.target.closest('[data-open-preview-url]');
  if (previewBtn) {
    if (isTeammateSession()) return true;
    const url = String(previewBtn.dataset.openPreviewUrl || '').trim();
    if (!url) return true;
    await openBrowserDrawer();
    await openBrowserUrl(url);
    return true;
  }
  const scriptBtn = e.target.closest('[data-run-project-script]');
  if (scriptBtn) {
    if (isTeammateSession()) return true;
    const cmd = String(scriptBtn.dataset.runProjectScript || '').trim();
    const name = String(scriptBtn.dataset.projectScriptName || '').trim();
    const previewUrl = String(scriptBtn.dataset.projectScriptPreview || '').trim();
    const autoOpen = scriptBtn.dataset.projectScriptAutoPreview === '1';
    if (!cmd) return true;
    if (!state.terminalOpen && state.splitMode !== 'terminal') {
      await openTerminalDrawer();
    }
    await runTerminalCommand(cmd, name || cmd.slice(0, 40));
    if (autoOpen && previewUrl) {
      await openBrowserDrawer();
      await openBrowserUrl(previewUrl);
    }
    return true;
  }
  const initBtn = e.target.closest('[data-init-project-config]');
  if (initBtn) {
    if (isTeammateSession()) return true;
    initBtn.disabled = true;
    try {
      const res = await initProjectConfig({ workspace: state.workspaceId });
      if (res?.config && typeof res.config === 'object') {
        state.projectConfig = {
          ...res.config,
          ok: true,
          found: true,
          source: res.path || 'agent-hub.json',
        };
      } else {
        await loadProjectConfig();
      }
      showToast(res?.created === false ? 'agent-hub.json already exists' : 'Created agent-hub.json', 'success', 2800);
      if (state.diffOpen || state.splitMode === 'diff') renderDiffDrawerUI();
      if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
    } catch (err) {
      showToast(err?.message || 'Could not create agent-hub.json', 'error');
    } finally {
      if (initBtn.isConnected) initBtn.disabled = false;
    }
    return true;
  }
  return false;
}

function renderWorkspaceGitBar() {
  const bar = $('workspaceGitBar');
  const diffBtn = $('diffToggleBtn');
  const diffPill = $('diffCountPill');
  const st = state.gitStatus;
  const isGit = Boolean(st?.isGit) || state.workspaceRepos.length > 1;
  const isSimple = state.uiMode === 'simple';

  if (bar) {
    if (!isGit || isSimple) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
    } else {
      const dirty = Number(st?.totals?.files ?? (st?.files || []).length ?? 0);
      const branch = st?.branch || (state.workspaceRepos.length > 1 ? `${state.workspaceRepos.length} repos` : 'HEAD');
      const dirtyHtml = dirty > 0
        ? `<span class="ws-git-dirty" title="${dirty} changed ${dirty === 1 ? 'file' : 'files'}"><span class="ws-git-dot" aria-hidden="true"></span>${dirty}</span>`
        : '<span class="ws-git-clean mono-meta">clean</span>';
      bar.innerHTML = `<button type="button" class="ws-git-pill" data-open-diff-drawer="1" title="Open Git Diff &amp; PR drawer (Ctrl+Shift+D)">
        ${iconSvg('gitBranch')}
        <span class="ws-git-branch">${escHtml(branch)}</span>
        ${dirtyHtml}
      </button>`;
      bar.classList.remove('hidden');
    }
  }

  if (diffBtn) {
    diffBtn.classList.toggle('hidden', !isGit || isSimple);
    diffBtn.classList.toggle('active-toggle', state.diffOpen || state.splitMode === 'diff');
  }
  if (diffPill) {
    const dirty = Number(st?.totals?.files ?? (st?.files || []).length ?? 0);
    diffPill.textContent = dirty > 0 ? String(dirty) : '';
    diffPill.classList.toggle('hidden', !isGit || dirty === 0);
  }
}

async function loadGitStatus() {
  if (state.uiMode === 'simple' || isTeammateSession()) {
    state.gitStatus = null;
    renderWorkspaceGitBar();
    return null;
  }
  const scope = activeGitQueryParams().toString();
  try {
    const ch = composerChannel();
    const res = await getGitStatus({
      channel: ch && ch !== 'all' ? ch : undefined,
      workspace: state.workspaceId || undefined,
      repo: activeGitRepo() || undefined,
    });
    if (scope !== activeGitQueryParams().toString()) return null;
    state.gitStatus = res;
    const wt = res?.channel_worktree || res?.worktree || null;
    if (composerChannel()) {
      if (wt) state.channelWorktrees[composerChannel()] = wt;
      else delete state.channelWorktrees[composerChannel()];
    }
  } catch {
    if (scope !== activeGitQueryParams().toString()) return null;
    state.gitStatus = { isGit: false };
  }
  renderWorkspaceGitBar();
  lastKitchenBarHtml = null;
  renderKitchenBarUI();
  return state.gitStatus;
}

function eligibleManagedAgents(channel) {
  const channelRoster = activeChannelRoster(channel);
  return Object.values(managedAgentStates()).filter(({ config: c, state: s }) =>
    c.enabled && !c.noChannels && (!c.channels?.length || c.channels.includes(channel)) &&
    !s?.auth_paused && !s?.budget_paused &&
    isAgentInChannelRoom(c.id, { channelRoster, channel, role: c.role, reachability: state.reachability }),
  );
}

function availableGitHubAgents() {
  const defaultHuman = String(state.publicConfig.defaultHuman || 'human').toLowerCase();
  const channel = composerChannel();
  const channelRoster = activeChannelRoster(channel);
  const managed = managedAgentStates();
  const managedIds = eligibleManagedAgents(channel).map(({ config }) => config.id);
  const regIds = (state.agents || [])
    .filter((a) => a?.id && !managed[a.id] && isAgentInChannelRoom(a.id, { channelRoster, channel, agent: a, reachability: state.reachability }))
    .filter((a) => a?.id && a.id !== 'system' && String(a.id).toLowerCase() !== defaultHuman && !a.metadata?.removed_at && !a.metadata?.retired_at)
    .map((a) => a.id);
  return [...new Set([...managedIds, ...regIds])];
}

function prDraftKey() {
  return JSON.stringify([state.workspaceId, composerChannel(), activeGitRepo(), state.gitStatus?.branch]);
}

async function loadGitHubDrawerData(opts) {
  const unavailable = (err) => ({ ok: false, available: false, error: err?.message });
  return Promise.all([getGitHubIssues(opts).catch(unavailable), getGitHubPrs(opts).catch(unavailable)]);
}

function renderDiffDrawerUI() {
  const ghAgents = availableGitHubAgents();
  if (!state.githubSelectedAgent || !ghAgents.includes(state.githubSelectedAgent)) {
    state.githubSelectedAgent = ghAgents[0] || '';
  }
  if (!ghAgents.includes(state.githubCompareAgent) || state.githubCompareAgent === state.githubSelectedAgent) {
    state.githubCompareAgent = ghAgents.find((a) => a !== state.githubSelectedAgent) || '';
  }
  const html = renderDiffDrawer({
    status: state.gitStatus,
    diffData: state.gitDiff,
    branches: state.gitBranches,
    checkpoints: state.gitCheckpoints,
    prStatus: state.gitPr,
    repos: isTeammateSession() ? [] : state.workspaceRepos,
    selectedRepo: state.diffSelectedRepo,
    projectConfig: isTeammateSession() ? null : state.projectConfig,
    scope: state.diffScope,
    viewMode: state.diffViewMode,
    selectedFile: state.diffSelectedFile,
    fileFilter: state.diffFileFilter,
    selectedCheckpoint: state.diffSelectedCheckpoint,
    commitMessage: state.diffCommitMsg,
    prFormOpen: state.diffPrDrafts.has(prDraftKey()),
    prDraft: state.diffPrDrafts.get(prDraftKey()),
    loading: state.diffLoading,
    busyAction: state.diffBusy,
    error: state.diffError,
    diffChips: state.diffChips,
    githubIssues: state.githubIssues,
    githubPrs: state.githubPrs,
    githubLoading: state.githubLoading,
    githubError: state.githubError,
    githubAgents: ghAgents,
    githubSelectedAgent: state.githubSelectedAgent,
    githubCompareAgent: state.githubCompareAgent,
  });
  const targets = [];
  if (state.diffOpen && $('diffBody')) targets.push($('diffBody'));
  if (state.splitMode === 'diff' && $('splitPaneBody')) targets.push($('splitPaneBody'));
  for (const el of targets) {
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    const selector = focused?.matches('[data-diff-filter]') ? '[data-diff-filter]'
      : focused?.closest('[data-diff-pr-form]') && focused.name ? `[data-diff-pr-form] [name="${focused.name}"]` : '';
    const selection = selector && focused.selectionStart != null ? [focused.selectionStart, focused.selectionEnd] : null;
    el.innerHTML = html;
    if (selector) {
      const inp = el.querySelector(selector);
      if (inp) {
        inp.focus();
        if (selection) inp.setSelectionRange(...selection);
      }
    }
  }
  if ($('diffSub') && state.gitStatus?.isGit) {
    if (state.diffScope === 'github') {
      const iCount = Array.isArray(state.githubIssues?.issues) ? state.githubIssues.issues.length : 0;
      const pCount = Array.isArray(state.githubPrs?.prs) ? state.githubPrs.prs.length : 0;
      $('diffSub').textContent = `${state.gitStatus.branch || 'HEAD'} · ${iCount} ${iCount === 1 ? 'issue' : 'issues'} · ${pCount} ${pCount === 1 ? 'PR' : 'PRs'}`;
    } else {
      const total = Number(state.gitStatus.totals?.files ?? (state.gitStatus.files || []).length ?? 0);
      $('diffSub').textContent = `${state.gitStatus.branch || 'HEAD'} · ${total} changed ${total === 1 ? 'file' : 'files'}`;
    }
  }
}

// Switching from a diff to Issues & PRs while discovery is pending must not
// send "github" as a git diff scope or let the older response repaint the drawer.
let diffRevision = 0;
async function refreshDiffDrawer({ loadAux = false } = {}) {
  const revision = ++diffRevision;
  const scope = state.diffScope;
  const github = scope === 'github';
  const workspace = state.workspaceId;
  const channel = composerChannel();
  const current = () => revision === diffRevision && scope === state.diffScope &&
    workspace === state.workspaceId && channel === composerChannel();
  state.diffLoading = true;
  state.githubLoading = github;
  state.diffError = state.githubError = '';
  renderDiffDrawerUI();
  try {
    if (!isTeammateSession() && (loadAux || !state.workspaceRepos.length)) await loadWorkspaceRepos();
    if (!current()) return;
    const repo = activeGitRepo();
    const opts = {
      channel: channel && channel !== 'all' ? channel : undefined,
      workspace: workspace || undefined,
      repo: repo || undefined,
    };
    const query = activeGitQueryParams().toString();
    const jobs = [loadGitStatus()];
    if (!isTeammateSession() && (loadAux || state.projectConfig === null)) {
      jobs.push(loadProjectConfig().catch(() => {}));
    }
    if (loadAux || !state.gitBranches || github) {
      jobs.push(api(`/api/git/branches?${query}`).then((r) => {
        if (current()) state.gitBranches = r;
      }).catch(() => {}));
      jobs.push(api(`/api/git/pr?${query}`).then((r) => {
        if (current()) state.gitPr = r;
      }).catch(() => { if (current()) state.gitPr = null; }));
    }
    if (github) {
      jobs.push(loadGitHubDrawerData(opts).then(([issues, prs]) => {
        if (!current()) return;
        state.githubIssues = issues;
        state.githubPrs = prs;
        if (issues.error && prs.error && issues.available !== false && prs.available !== false) {
          state.githubError = issues.error;
        }
      }));
    } else {
      if (loadAux || scope === 'checkpoint') {
        const checkpoints = api(`/api/git/checkpoints?${query}`).then((r) => {
          if (!current()) return;
          state.gitCheckpoints = Array.isArray(r?.checkpoints) ? r.checkpoints : [];
          if (!state.gitCheckpoints.some((c) => c.ref === state.diffSelectedCheckpoint)) {
            state.diffSelectedCheckpoint = state.gitCheckpoints[0]?.ref || '';
          }
        }).catch(() => {});
        if (scope === 'checkpoint') await checkpoints;
        else jobs.push(checkpoints);
      }
      if (!current()) return;
      if (scope === 'checkpoint' && !state.diffSelectedCheckpoint) {
        state.gitDiff = { ok: true, scope, files: [], diff: '' };
      } else {
        jobs.push(getGitDiff({
          ...opts, scope, file: state.diffSelectedFile || undefined,
          from: scope === 'checkpoint' ? state.diffSelectedCheckpoint : undefined,
        }).then((r) => { if (current()) state.gitDiff = r; }));
      }
    }
    await Promise.all(jobs);
  } catch (err) {
    if (current()) state.diffError = err.message || 'Could not load git diff';
  } finally {
    if (revision === diffRevision) {
      state.diffLoading = state.githubLoading = false;
      renderDiffDrawerUI();
    }
  }
}

async function openDiffDrawer({ scope = null, file = '', fromRef = '' } = {}) {
  if (state.uiMode === 'simple') return;
  if (scope) state.diffScope = scope;
  if (file) state.diffSelectedFile = file;
  if (fromRef) {
    state.diffScope = 'checkpoint';
    state.diffSelectedCheckpoint = fromRef;
  }
  if (state.splitMode === 'diff') {
    await refreshDiffDrawer({ loadAux: true });
    return;
  }
  state.diffOpen = true;
  state.inspectedAgentId = null;
  if (state.threadData) closeThread();
  $('rosterMode')?.classList.add('hidden');
  $('threadMode')?.classList.add('hidden');
  $('kitchenMode')?.classList.add('hidden');
  $('diffMode')?.classList.remove('hidden');
  applyRightPanelWidth({ expand: true });
  renderWorkspaceGitBar();
  if (window.innerWidth <= 1120) openRightDrawer();
  await refreshDiffDrawer({ loadAux: true });
}

function closeDiffDrawer() {
  state.diffOpen = false;
  $('diffMode')?.classList.add('hidden');
  if (!state.threadData && !state.inspectedAgentId) $('rosterMode')?.classList.remove('hidden');
  applyRightPanelWidth();
  renderWorkspaceGitBar();
}

function bindDiffContainerEvents(container) {
  if (!container) return;
  container.addEventListener('input', (e) => {
    const prForm = e.target.closest('[data-diff-pr-form]');
    if (prForm) {
      const draft = state.diffPrDrafts.get(prDraftKey());
      if (draft) {
        const fields = prForm.elements;
        Object.assign(draft, { title: fields.title.value, body: fields.body.value, base: fields.base.value, draft: fields.draft.checked });
      }
      return;
    }
    const filter = e.target.closest('[data-diff-filter]');
    if (filter) {
      state.diffFileFilter = filter.value;
      renderDiffDrawerUI();
      return;
    }
    const msgInp = e.target.closest('[data-diff-commit-form] input[name="message"]');
    if (msgInp) state.diffCommitMsg = msgInp.value;
  });
  container.addEventListener('change', async (e) => {
    const repoSel = e.target.closest('#diffRepoSelect, [data-diff-repo-select]');
    if (repoSel) {
      state.diffSelectedRepo = repoSel.value;
      state.diffSelectedFile = '';
      state.gitStatus = state.gitDiff = state.githubIssues = state.githubPrs = null;
      state.gitBranches = null;
      state.gitPr = null;
      await refreshDiffDrawer({ loadAux: true });
      return;
    }
    const brSel = e.target.closest('[data-diff-branch-select]');
    if (brSel) {
      try {
        await api('/api/git/checkout', {
          method: 'POST',
          body: JSON.stringify({
            channel: composerChannel(),
            workspace: state.workspaceId,
            repo: activeGitRepo() || undefined,
            branch: brSel.value,
          }),
        });
        showToast(`Switched branch to ${brSel.value}`, 'success');
        await refreshDiffDrawer({ loadAux: true });
      } catch (err) {
        showToast(err.message, 'error');
        await refreshDiffDrawer({ loadAux: true });
      }
      return;
    }
    const cpSel = e.target.closest('[data-diff-checkpoint-select]');
    if (cpSel) {
      state.diffSelectedCheckpoint = cpSel.value;
      await refreshDiffDrawer();
      return;
    }
    const ghAgentSel = e.target.closest('[data-gh-agent-select]');
    if (ghAgentSel) {
      state.githubSelectedAgent = ghAgentSel.value;
      renderDiffDrawerUI();
      return;
    }
    const ghCmpSel = e.target.closest('[data-gh-compare-agent-select]');
    if (ghCmpSel) {
      state.githubCompareAgent = ghCmpSel.value;
      renderDiffDrawerUI();
    }
  });
  container.addEventListener('submit', async (e) => {
    const commitForm = e.target.closest('[data-diff-commit-form]');
    if (commitForm) {
      e.preventDefault();
      const message = commitForm.querySelector('input[name="message"]')?.value?.trim() || '';
      if (!message) return showToast('Enter a commit message first.', 'info');
      const hasStaged = (state.gitStatus?.files || []).some((f) => f.staged);
      state.diffBusy = 'commit';
      renderDiffDrawerUI();
      try {
        await api('/api/git/commit', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, message, stageAll: !hasStaged }),
        });
        state.diffCommitMsg = '';
        showToast('Committed changes', 'success');
        await refreshDiffDrawer({ loadAux: true });
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    const prForm = e.target.closest('[data-diff-pr-form]');
    if (prForm) {
      e.preventDefault();
      const key = prDraftKey();
      const saved = state.diffPrDrafts.get(key);
      if (state.diffBusy || state.diffLoading || !saved) return;
      const title = prForm.querySelector('input[name="title"]')?.value?.trim() || '';
      const body = prForm.querySelector('textarea[name="body"]')?.value?.trim() || '';
      const base = prForm.elements.base.value.trim();
      const draft = prForm.querySelector('input[name="draft"]')?.checked === true;
      if (!title) return showToast('Enter a PR title.', 'info');
      Object.assign(saved, { title, body, base, draft, error: '' });
      state.diffBusy = 'pr';
      renderDiffDrawerUI();
      try {
        const res = await api('/api/git/pr', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined,
            expected_branch: state.gitStatus.branch, expected_head: saved.generated?.head, title, body, base, draft }),
        });
        if (!res?.ok) throw new Error(res?.error || 'GitHub did not confirm this pull request.');
        state.diffPrDrafts.delete(key);
        const number = res.url?.match(/\/pull\/(\d+)/)?.[1];
        showToast(number ? `Opened PR #${number}` : 'Pull request created', 'success');
        await refreshDiffDrawer({ loadAux: true });
      } catch (err) {
        saved.error = err.message;
        showToast(err.message, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
    }
  });
  container.addEventListener('click', async (e) => {
    if ((container !== $('splitPaneBody') || state.splitMode === 'diff') && (await handleProjectScriptClick(e))) return;
    const scopeBtn = e.target.closest('[data-diff-scope]');
    if (scopeBtn) {
      state.diffScope = scopeBtn.dataset.diffScope;
      state.diffSelectedFile = '';
      await refreshDiffDrawer({ loadAux: state.diffScope === 'checkpoint' });
      return;
    }
    const viewBtn = e.target.closest('[data-diff-view]');
    if (viewBtn) {
      state.diffViewMode = viewBtn.dataset.diffView;
      renderDiffDrawerUI();
      return;
    }
    const selFile = e.target.closest('[data-diff-select-file]');
    if (selFile) {
      state.diffSelectedFile = selFile.dataset.diffSelectFile;
      await refreshDiffDrawer();
      return;
    }
    if (e.target.closest('[data-diff-refresh]')) {
      await refreshDiffDrawer({ loadAux: true });
      return;
    }
    const openFile = e.target.closest('[data-open-file]');
    if (openFile) {
      await openFileInEditor(openFile.dataset.openFile);
      return;
    }
    const stageBtn = e.target.closest('[data-diff-stage]');
    if (stageBtn) {
      try {
        await api('/api/git/stage', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, files: [stageBtn.dataset.diffStage] }),
        });
        await refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-diff-stage-all]')) {
      try {
        await api('/api/git/stage', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, files: [] }),
        });
        await refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const unstageBtn = e.target.closest('[data-diff-unstage]');
    if (unstageBtn) {
      try {
        await api('/api/git/unstage', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, files: [unstageBtn.dataset.diffUnstage] }),
        });
        await refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-diff-unstage-all]')) {
      try {
        await api('/api/git/unstage', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, files: [] }),
        });
        await refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const discardBtn = e.target.closest('[data-diff-discard]');
    if (discardBtn) {
      const fp = discardBtn.dataset.diffDiscard;
      const includeUntracked = discardBtn.dataset.untracked === '1';
      if (!window.confirm(`Discard local changes to ${fp}? This cannot be undone.`)) return;
      try {
        await api('/api/git/discard', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, files: [fp], includeUntracked }),
        });
        showToast(`Discarded ${fp}`, 'info');
        await refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-diff-push]')) {
      state.diffBusy = 'push';
      renderDiffDrawerUI();
      try {
        await api('/api/git/push', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, setUpstream: true }),
        });
        showToast('Pushed branch to remote', 'success');
        await refreshDiffDrawer({ loadAux: true });
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    if (e.target.closest('[data-diff-pull]')) {
      state.diffBusy = 'pull';
      renderDiffDrawerUI();
      try {
        await api('/api/git/pull', {
          method: 'POST',
          body: JSON.stringify({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined }),
        });
        showToast('Pulled latest changes', 'success');
        await refreshDiffDrawer({ loadAux: true });
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    if (e.target.closest('[data-pr-commits]')) {
      const key = prDraftKey();
      const draft = state.diffPrDrafts.get(key);
      if (!draft || state.diffBusy || state.diffLoading) return;
      const base = draft.base.trim();
      state.diffBusy = 'pr-draft';
      draft.error = '';
      renderDiffDrawerUI();
      try {
        const data = await api(`/api/git/pr/draft?${activeGitQueryParams({ base })}`);
        if (key !== prDraftKey() || data.branch !== state.gitStatus?.branch || draft.base.trim() !== base) {
          throw new Error('The branch or base changed while reading commits. Try again.');
        }
        // Rebuild only untouched fields, including when a refresh follows a new commit.
        for (const field of ['title', 'body']) {
          if (!draft[field].trim() || draft[field] === draft.generated?.[field]) draft[field] = data[field];
        }
        draft.base = data.base;
        draft.generated = data;
      } catch (err) {
        draft.error = err.message;
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    const togglePr = e.target.closest('[data-diff-toggle-pr]');
    if (togglePr) {
      const key = prDraftKey();
      if (togglePr.dataset.diffTogglePr === '1') state.diffPrDrafts.set(key, { title: '', body: '', base: '', draft: false });
      else state.diffPrDrafts.delete(key);
      renderDiffDrawerUI();
      container.querySelector('[data-diff-pr-form] [name="title"]')?.focus();
      return;
    }
    const fixIssueBtn = e.target.closest('[data-gh-fix-issue]');
    if (fixIssueBtn) {
      const num = Number(fixIssueBtn.dataset.ghFixIssue || 0);
      if (!num) return;
      const agent = state.githubSelectedAgent;
      if (!availableGitHubAgents().includes(agent)) return showToast('Choose an AI in this room.', 'info');
      state.diffBusy = `issue-${num}`;
      renderDiffDrawerUI();
      try {
        const res = await startIssueWorktree(num, {
          agent,
          repo: activeGitRepo() || undefined,
          blind: false,
          base_branch: state.gitStatus?.branch || undefined,
          channel: composerChannel(),
          workspace: state.workspaceId || 'default',
        });
        const br = res?.worktree?.branch || `issue-${num}`;
        showToast(`Started worktree ${br} for #${num} with @${agent}`, 'success', 3200);
        loadNeedsYou().catch(() => {});
        if (state.view === 'claims' && state.claimsViewMode === 'worktrees') loadWorktrees().catch(() => {});
      } catch (err) {
        showToast(err?.message || `Could not start worktree for issue #${num}`, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    const blindIssueBtn = e.target.closest('[data-gh-blind-issue]');
    if (blindIssueBtn) {
      const num = Number(blindIssueBtn.dataset.ghBlindIssue || 0);
      if (!num) return;
      const agentsPool = availableGitHubAgents();
      const first = state.githubSelectedAgent;
      const second = state.githubCompareAgent;
      if (!agentsPool.includes(first) || !agentsPool.includes(second) || first === second) return showToast('Choose two AIs in this room.', 'info');
      state.diffBusy = `issue-blind-${num}`;
      renderDiffDrawerUI();
      try {
        await startIssueWorktree(num, {
          agents: [first, second],
          repo: activeGitRepo() || undefined,
          blind: true,
          base_branch: state.gitStatus?.branch || undefined,
          channel: composerChannel(),
          workspace: state.workspaceId || 'default',
        });
        showToast(`Launched Blind Compare on issue #${num} (@${first} vs @${second})`, 'success', 3400);
        loadNeedsYou().catch(() => {});
      } catch (err) {
        showToast(err?.message || `Could not start blind compare for issue #${num}`, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
      return;
    }
    const prFeedbackBtn = e.target.closest('[data-gh-send-pr-feedback]');
    if (prFeedbackBtn) {
      const num = Number(prFeedbackBtn.dataset.ghSendPrFeedback || 0);
      if (!num) return;
      const agent = state.githubSelectedAgent;
      const scope = { repo: activeGitRepo() || undefined, channel: composerChannel(), workspace: state.workspaceId || 'default' };
      const key = prDraftKey();
      state.diffBusy = `pr-feedback-${num}`;
      renderDiffDrawerUI();
      try {
        const data = await getPrFeedback(num, { ...scope, review: true });
        if (key !== prDraftKey() || state.diffScope !== 'github' || (!state.diffOpen && state.splitMode !== 'diff')) return;
        if (!data?.review) throw new Error(data?.reason || 'Could not load GitHub feedback.');
        openPrReview(num, agent, scope, data);
      } catch (err) {
        showToast(err?.message || `Could not load PR #${num} feedback`, 'error');
      } finally {
        state.diffBusy = '';
        renderDiffDrawerUI();
      }
    }
  });
}

// ---------- Worktree Terminal Drawer ----------

function activeTerminalAgent() {
  const snap = runnerSnapshot();
  const chef = resolveActiveChef($('msgInput')?.value || '', {
    selectedChefId: state.selectedChefId,
    managedAgents: snap.agents,
  });
  return chef?.config?.id || '';
}

function renderTerminalDrawerUI() {
  const activeWs = currentWorkspace();
  const chWt = state.channelWorktrees[composerChannel()];
  const html = renderTerminalDrawer({
    cwd: chWt?.worktree_path || activeWs?.cwd || state.publicConfig.rootDir || '',
    branch: chWt?.branch || state.gitStatus?.branch || '',
    presets: state.terminalPresets,
    runs: state.terminalRuns,
    activeRunId: state.terminalActiveRunId,
    activeAgent: activeTerminalAgent(),
  });
  const scriptsSlotHtml = !isTeammateSession() && state.projectConfig !== null
    ? `<div class="term-project-scripts-slot">${renderProjectScriptsBar(state.projectConfig)}</div>`
    : '';
  const injectScriptsSlot = (container) => {
    if (!scriptsSlotHtml || !container) return;
    const head = container.querySelector('.term-drawer-head');
    if (head) head.insertAdjacentHTML('afterend', scriptsSlotHtml);
  };
  const drawer = $('terminalDrawer');
  if (drawer) {
    const showBottom = state.terminalOpen && state.uiMode !== 'simple' && state.view === 'chat' && state.splitMode !== 'terminal';
    drawer.classList.toggle('hidden', !showBottom);
    if (showBottom) {
      const prevCmd = drawer.querySelector('#termCmdInput')?.value || '';
      const hadFocus = document.activeElement?.id === 'termCmdInput';
      drawer.innerHTML = html;
      injectScriptsSlot(drawer);
      const inp = drawer.querySelector('#termCmdInput');
      if (inp && prevCmd) inp.value = prevCmd;
      if (inp && hadFocus) inp.focus();
      const out = drawer.querySelector('[data-term-output]');
      if (out) out.scrollTop = out.scrollHeight;
    } else if (drawer.innerHTML) {
      drawer.innerHTML = '';
    }
  }
  if (state.splitMode === 'terminal' && $('splitPaneBody')) {
    const prevCmd = $('splitPaneBody').querySelector('#termCmdInput')?.value || '';
    const hadFocus = document.activeElement?.id === 'termCmdInput';
    $('splitPaneBody').innerHTML = html;
    injectScriptsSlot($('splitPaneBody'));
    const inp = $('splitPaneBody').querySelector('#termCmdInput');
    if (inp && prevCmd) inp.value = prevCmd;
    if (inp && hadFocus) inp.focus();
    const out = $('splitPaneBody').querySelector('[data-term-output]');
    if (out) out.scrollTop = out.scrollHeight;
  }
  $('terminalToggleBtn')?.classList.toggle('active-toggle', state.terminalOpen || state.splitMode === 'terminal');
  $('terminalToggleBtn')?.setAttribute('aria-pressed', String(state.terminalOpen || state.splitMode === 'terminal'));
}

async function loadTerminalData() {
  if (state.uiMode === 'simple') return;
  const qs = activeGitQueryParams();
  const [presetsRes, runsRes] = await Promise.all([
    api(`/api/terminal/presets?${qs.toString()}`).catch(() => null),
    api(`/api/terminal/runs?workspace=${encodeURIComponent(state.workspaceId || 'default')}`).catch(() => null),
    !isTeammateSession() ? loadProjectConfig().catch(() => null) : Promise.resolve(null),
  ]);
  if (Array.isArray(presetsRes?.presets)) state.terminalPresets = presetsRes.presets;
  if (Array.isArray(runsRes?.runs)) {
    // Preserve live streamed chunks if already cached
    const byId = new Map(state.terminalRuns.map((r) => [r.id, r]));
    state.terminalRuns = runsRes.runs.map((r) => {
      const existing = byId.get(r.id);
      return existing && (existing.chunks?.length || 0) > (r.chunks?.length || 0)
        ? { ...r, chunks: existing.chunks }
        : r;
    });
    if (!state.terminalActiveRunId && state.terminalRuns.length) {
      state.terminalActiveRunId = state.terminalRuns[0].id;
    }
  }
  renderTerminalDrawerUI();
}

async function openTerminalDrawer() {
  if (state.uiMode === 'simple') return;
  if (state.view !== 'chat') switchView('chat');
  state.terminalOpen = true;
  renderTerminalDrawerUI();
  await loadTerminalData();
  $('terminalDrawer')?.querySelector('#termCmdInput')?.focus();
}

function closeTerminalDrawer() {
  state.terminalOpen = false;
  renderTerminalDrawerUI();
}

function toggleTerminalDrawer() {
  if (state.uiMode === 'simple') return;
  if (state.terminalOpen) closeTerminalDrawer();
  else openTerminalDrawer();
}

async function runTerminalCommand(command, label = '') {
  const cmd = String(command || '').trim();
  if (!cmd) return;
  state.terminalHistory = pushTerminalHistory(window.localStorage, cmd);
  state.terminalHistIdx = -1;
  try {
    const res = await api('/api/terminal/run', {
      method: 'POST',
      body: JSON.stringify({
        channel: composerChannel(),
        workspace: state.workspaceId,
        command: cmd,
        label: label || cmd.slice(0, 40),
      }),
    });
    const run = res?.run || res;
    if (run?.id) {
      const normalized = { ...run, chunks: Array.isArray(run.chunks) ? run.chunks : [] };
      state.terminalRuns = [normalized, ...state.terminalRuns.filter((r) => r.id !== run.id)].slice(0, 30);
      state.terminalActiveRunId = run.id;
    }
    renderTerminalDrawerUI();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function bindTerminalContainerEvents(container) {
  if (!container) return;
  container.addEventListener('click', async (e) => {
    if ((container !== $('splitPaneBody') || state.splitMode === 'terminal') && (await handleProjectScriptClick(e))) return;
    const preset = e.target.closest('[data-term-preset]');
    if (preset) {
      await runTerminalCommand(preset.dataset.termPreset, preset.dataset.termLabel || '');
      return;
    }
    const stopBtn = e.target.closest('[data-term-stop]');
    if (stopBtn) {
      try {
        await api(`/api/terminal/runs/${encodeURIComponent(stopBtn.dataset.termStop)}/stop`, { method: 'POST', body: '{}' });
        showToast('Stopping terminal command…', 'info', 1800);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-term-clear]')) {
      const run = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId);
      if (run) run.chunks = [];
      renderTerminalDrawerUI();
      return;
    }
    if (e.target.closest('[data-term-send-agent]')) {
      const run = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId) || state.terminalRuns[0];
      if (!run) return;
      const snippet = buildSendOutputPrompt(run, activeTerminalAgent());
      const box = $('msgInput');
      box.value = box.value.trim() ? `${box.value.trim()}\n\n${snippet}` : snippet;
      syncComposerRows(box, 2, 8);
      persistCurrentDraft();
      updateNotifyBar();
      box.focus();
      showToast('Inserted terminal output into composer', 'success', 2200);
      return;
    }
    if (e.target.closest('[data-term-close]')) {
      if (state.splitMode === 'terminal') setSplitMode('off');
      else closeTerminalDrawer();
    }
  });
  container.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-term-select-run]');
    if (sel) {
      state.terminalActiveRunId = sel.value;
      renderTerminalDrawerUI();
    }
  });
  container.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-term-form]');
    if (!form) return;
    e.preventDefault();
    const inp = form.querySelector('input[name="command"]');
    const cmd = inp?.value?.trim() || '';
    if (!cmd) return;
    inp.value = '';
    await runTerminalCommand(cmd);
  });
  container.addEventListener('keydown', (e) => {
    const inp = e.target.closest('#termCmdInput');
    if (!inp) return;
    if (e.key === 'ArrowUp' && state.terminalHistory.length) {
      e.preventDefault();
      state.terminalHistIdx = state.terminalHistIdx < 0
        ? state.terminalHistory.length - 1
        : Math.max(0, state.terminalHistIdx - 1);
      inp.value = state.terminalHistory[state.terminalHistIdx] || '';
      inp.setSelectionRange(inp.value.length, inp.value.length);
    } else if (e.key === 'ArrowDown' && state.terminalHistory.length) {
      e.preventDefault();
      if (state.terminalHistIdx < 0) return;
      state.terminalHistIdx += 1;
      if (state.terminalHistIdx >= state.terminalHistory.length) {
        state.terminalHistIdx = -1;
        inp.value = '';
      } else {
        inp.value = state.terminalHistory[state.terminalHistIdx] || '';
      }
    }
  });
}

// ---------- v3.7.0 Slide-Out Browser Preview, Design Mode & Screenshot Annotator ----------

let browserCanvasImage = null;
let browserCanvasImageSrc = '';
let browserDragBox = null;

function parseBrowserViewportPreset(presetValue) {
  const m = /^(\d{3,4})x(\d{3,4})$/i.exec(String(presetValue || '').trim());
  if (!m) return { width: 1280, height: 800 };
  return { width: Number(m[1]), height: Number(m[2]) };
}

function normalizeBrowserUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'http://localhost:3000';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function countBrowserConsoleErrors() {
  const jsErrors = (state.browser.consoleEntries || []).filter((entry) => {
    const lvl = String(entry?.level || entry?.type || '').trim().toLowerCase();
    return lvl === 'error' || lvl === 'exception' || lvl === 'pageerror' || lvl === 'uncaught' || lvl === 'assert';
  }).length;
  const netErrors = (state.browser.networkErrors || []).length;
  if (jsErrors > 0 || netErrors > 0) return jsErrors + netErrors;
  return (
    Number(state.browser.status?.consoleErrorCount || 0) +
    Number(state.browser.status?.networkErrorCount || 0)
  );
}

function mapBrowserCanvasCoords(canvas, clientX, clientY, viewport = state.browser.viewport) {
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  const vw = Math.max(1, Number(viewport?.width || canvas.width || 1280));
  const vh = Math.max(1, Number(viewport?.height || canvas.height || 800));
  const scaleX = vw / rect.width;
  const scaleY = vh / rect.height;
  return {
    x: Math.max(0, Math.min(vw, Math.round((clientX - rect.left) * scaleX))),
    y: Math.max(0, Math.min(vh, Math.round((clientY - rect.top) * scaleY))),
  };
}

function drawBrowserPinBadge(ctx, cx, cy, num, scale = 1) {
  const r = Math.round(13 * scale);
  const x = Math.max(r + 2, Math.min(ctx.canvas.width - r - 2, cx));
  const y = Math.max(r + 2, Math.min(ctx.canvas.height - r - 2, cy));
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 4 * scale;
  ctx.shadowOffsetY = 1.5 * scale;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#d9532f';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 2.25 * scale;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(12 * scale)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(num), x, y + 0.5 * scale);
  ctx.restore();
}

function drawBrowserCanvas() {
  const canvas = $('browserCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const vw = Math.max(1, Number(state.browser.viewport?.width || 1280));
  const vh = Math.max(1, Number(state.browser.viewport?.height || 800));
  if (canvas.width !== vw) canvas.width = vw;
  if (canvas.height !== vh) canvas.height = vh;

  ctx.clearRect(0, 0, vw, vh);
  if (browserCanvasImage && browserCanvasImage.complete && browserCanvasImage.naturalWidth > 0) {
    ctx.drawImage(browserCanvasImage, 0, 0, vw, vh);
  } else {
    ctx.fillStyle = '#14161b';
    ctx.fillRect(0, 0, vw, vh);
  }

  const s = Math.max(1, vw / 640);

  // Inspect mode: highlight inspected element bounding box in vermilion #d9532f
  const el = state.browser.inspectedElement;
  if (state.browser.mode === 'inspect' && el && el.found !== false && el.rect) {
    const rx = Number(el.rect.x || 0);
    const ry = Number(el.rect.y || 0);
    const rw = Math.max(2, Number(el.rect.width || 0));
    const rh = Math.max(2, Number(el.rect.height || 0));
    ctx.save();
    ctx.fillStyle = 'rgba(217, 83, 47, 0.14)';
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4 * s;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#d9532f';
    ctx.lineWidth = 2.25 * s;
    ctx.strokeRect(rx, ry, rw, rh);

    const tagText = `${el.selector || el.tag || 'element'} (${Math.round(rw)}×${Math.round(rh)})`;
    const clipped = tagText.length > 48 ? `${tagText.slice(0, 47)}…` : tagText;
    ctx.font = `600 ${Math.round(11 * s)}px ui-monospace, Menlo, Consolas, monospace`;
    const padX = Math.round(6 * s);
    const boxH = Math.round(20 * s);
    const boxW = Math.min(vw - 8, Math.ceil(ctx.measureText(clipped).width + padX * 2));
    const lx = Math.max(4, Math.min(vw - boxW - 4, rx));
    const ly = ry >= boxH + 6 ? ry - boxH - 4 : Math.min(vh - boxH - 4, ry + 4);
    ctx.fillStyle = '#131519';
    ctx.fillRect(lx, ly, boxW, boxH);
    ctx.strokeStyle = '#d9532f';
    ctx.lineWidth = 1.25 * s;
    ctx.strokeRect(lx, ly, boxW, boxH);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(clipped, lx + padX, ly + boxH / 2);
    ctx.restore();
  }

  // Annotate mode: draw numbered pins (#1, #2) and dragged callout boxes
  if (state.browser.mode === 'annotate') {
    const anns = Array.isArray(state.browser.annotations) ? state.browser.annotations : [];
    anns.forEach((ann, idx) => {
      const num = Number(ann?.num || idx + 1);
      const ax = Number(ann?.x || 0);
      const ay = Number(ann?.y || 0);
      if (ann?.kind === 'box') {
        const aw = Math.max(4, Number(ann?.w || 0));
        const ah = Math.max(4, Number(ann?.h || 0));
        ctx.save();
        ctx.fillStyle = 'rgba(217, 83, 47, 0.12)';
        ctx.fillRect(ax, ay, aw, ah);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 4 * s;
        ctx.strokeRect(ax, ay, aw, ah);
        ctx.strokeStyle = '#d9532f';
        ctx.lineWidth = 2.25 * s;
        ctx.strokeRect(ax, ay, aw, ah);
        ctx.restore();
        drawBrowserPinBadge(ctx, ax, ay, num, s);
      } else {
        drawBrowserPinBadge(ctx, ax, ay, num, s);
      }
    });

    if (browserDragBox) {
      const bx = Math.min(browserDragBox.startX, browserDragBox.curX);
      const by = Math.min(browserDragBox.startY, browserDragBox.curY);
      const bw = Math.abs(browserDragBox.curX - browserDragBox.startX);
      const bh = Math.abs(browserDragBox.curY - browserDragBox.startY);
      ctx.save();
      ctx.fillStyle = 'rgba(217, 83, 47, 0.14)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.setLineDash([6 * s, 4 * s]);
      ctx.strokeStyle = '#d9532f';
      ctx.lineWidth = 2.25 * s;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.restore();
    }
  }
}

function syncBrowserCanvasImage(dataUrl) {
  const src = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (!src) {
    browserCanvasImage = null;
    browserCanvasImageSrc = '';
    drawBrowserCanvas();
    return;
  }
  if (src === browserCanvasImageSrc && browserCanvasImage) {
    drawBrowserCanvas();
    return;
  }
  browserCanvasImageSrc = src;
  const img = new Image();
  img.onload = () => {
    if (browserCanvasImageSrc !== src) return;
    browserCanvasImage = img;
    drawBrowserCanvas();
  };
  img.onerror = () => {
    if (browserCanvasImageSrc !== src) return;
    browserCanvasImage = null;
    drawBrowserCanvas();
  };
  img.src = src;
}

function syncBrowserHeaderAndStage() {
  const b = state.browser;
  const badge = $('browserPageBadge');
  if (badge) {
    if (b.status?.available === false) {
      badge.textContent = 'Unavailable';
      badge.title = 'No local Chromium browser detected';
    } else if (b.loading) {
      badge.textContent = 'Loading…';
      badge.title = b.url || 'Loading page';
    } else if (b.status?.running || b.screenshotDataUrl) {
      let hostLabel = b.title || b.url || 'Connected';
      if (!b.title && b.url) {
        try {
          const parsed = new URL(b.url);
          hostLabel = `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
        } catch {
          hostLabel = b.url;
        }
      }
      badge.textContent = hostLabel.length > 34 ? `${hostLabel.slice(0, 33)}…` : hostLabel;
      badge.title = b.title && b.url ? `${b.title} — ${b.url}` : b.url || b.title || 'Live preview';
    } else {
      badge.textContent = b.status?.binaryName ? `Idle · ${b.status.binaryName}` : 'Idle';
      badge.title = b.status?.binaryName ? `Detected ${b.status.binaryName}` : 'No page open';
    }
  }

  $('browserModeTabs')?.querySelectorAll('[data-browser-mode]').forEach((btn) => {
    const active = btn.dataset.browserMode === b.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const stage = $('browserStage');
  if (stage) stage.dataset.mode = b.mode || 'inspect';

  const annCount = Array.isArray(b.annotations) ? b.annotations.length : 0;
  const annBadge = $('browserAnnotateBadge');
  if (annBadge) {
    annBadge.textContent = String(annCount);
    annBadge.classList.toggle('hidden', annCount === 0);
  }

  const errCount = countBrowserConsoleErrors();
  for (const el of [$('browserConsoleBadge'), $('browserErrorBadge')]) {
    if (!el) continue;
    el.textContent = String(errCount);
    el.classList.toggle('hidden', errCount === 0);
  }

  const hasShot = Boolean(b.screenshotDataUrl);
  $('browserCanvas')?.classList.toggle('hidden', !hasShot);
  $('browserStagePlaceholder')?.classList.toggle('hidden', hasShot);
  $('browserLoadingBar')?.classList.toggle('hidden', !b.loading);

  if (!hasShot) {
    const titleEl = $('browserStageTitle');
    const descEl = $('browserStageDesc');
    if (b.status?.available === false) {
      if (titleEl) titleEl.textContent = 'Local Chromium browser not found';
      if (descEl) {
        descEl.textContent =
          'No local Chrome/Edge/Chromium detected — install Chrome or Edge or set AGENT_HUB_BROWSER_PATH';
      }
    } else {
      if (titleEl) titleEl.textContent = b.loading ? 'Launching headless browser…' : 'No page open yet';
      if (descEl) {
        descEl.innerHTML =
          'Enter a local URL (e.g. <code>http://localhost:3000</code>) and click <strong>Open</strong> to inspect DOM styles or drop numbered screenshot pins.';
      }
    }
  }

  const vpKey = `${b.viewport?.width || 1280}x${b.viewport?.height || 800}`;
  const vpSel = $('browserViewportSelect');
  if (vpSel && [...vpSel.options].some((o) => o.value === vpKey)) {
    vpSel.value = vpKey;
  }

  const unavailable = b.status?.available === false;
  if ($('browserOpenBtn')) $('browserOpenBtn').disabled = b.loading || unavailable;
  if ($('browserRefreshBtn')) $('browserRefreshBtn').disabled = b.loading || unavailable;
  if ($('browserStopBtn')) $('browserStopBtn').disabled = b.loading || (!b.status?.running && !hasShot);
}

function renderBrowserInspectorUI() {
  const pane = $('browserInspectorPane');
  if (!pane) return;
  pane.innerHTML = renderBrowserInspectorPane(state.browser, {
    agents: availableGitHubAgents(),
    defaultHuman: state.publicConfig.defaultHuman || 'human',
  });
}

function applyBrowserSnapshot(res, { clearAnnotations = false } = {}) {
  if (!res || typeof res !== 'object') return;
  const b = state.browser;
  if (res.url) b.url = String(res.url);
  if (res.title !== undefined) b.title = String(res.title || '');
  if (res.viewport && Number(res.viewport.width) > 0 && Number(res.viewport.height) > 0) {
    b.viewport = { width: Math.round(Number(res.viewport.width)), height: Math.round(Number(res.viewport.height)) };
  }
  if (typeof res.screenshotDataUrl === 'string') {
    b.screenshotDataUrl = res.screenshotDataUrl;
  }
  if (res.console && typeof res.console === 'object') {
    if (Array.isArray(res.console.entries)) b.consoleEntries = res.console.entries;
    if (Array.isArray(res.console.network_errors)) b.networkErrors = res.console.network_errors;
  }
  b.status = {
    ...(b.status || {}),
    available: true,
    running: true,
    url: b.url,
    title: b.title,
    viewport: b.viewport,
    consoleErrorCount: res.console_error_count ?? b.status?.consoleErrorCount ?? 0,
    networkErrorCount: res.network_error_count ?? b.status?.networkErrorCount ?? 0,
  };
  if (clearAnnotations) {
    b.annotations = [];
    b.inspectedElement = null;
    b.cropDataUrl = '';
  }
  const urlInp = $('browserUrlInput');
  if (urlInp && document.activeElement !== urlInp && b.url) {
    urlInp.value = b.url;
  }
  syncBrowserCanvasImage(b.screenshotDataUrl);
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
}

async function loadBrowserStatus() {
  if (isTeammateSession()) return null;
  try {
    const st = await getBrowserStatus();
    if (st && typeof st === 'object') {
      state.browser.status = st;
      if (st.url) state.browser.url = String(st.url);
      if (st.title !== undefined) state.browser.title = String(st.title || '');
      if (st.viewport && Number(st.viewport.width) > 0 && Number(st.viewport.height) > 0) {
        state.browser.viewport = {
          width: Math.round(Number(st.viewport.width)),
          height: Math.round(Number(st.viewport.height)),
        };
      }
      const urlInp = $('browserUrlInput');
      if (urlInp && document.activeElement !== urlInp && st.url) {
        urlInp.value = st.url;
      }
      if (st.running && st.available !== false) {
        const [shotRes, conRes] = await Promise.all([
          getBrowserScreenshot().catch(() => null),
          getBrowserConsole().catch(() => null),
        ]);
        if (conRes && typeof conRes === 'object') {
          if (Array.isArray(conRes.entries)) state.browser.consoleEntries = conRes.entries;
          if (Array.isArray(conRes.network_errors)) state.browser.networkErrors = conRes.network_errors;
        }
        if (shotRes && shotRes.ok !== false) {
          applyBrowserSnapshot(shotRes);
          return st;
        }
      }
    }
  } catch (err) {
    state.browser.error = err?.message || 'Could not check browser preview status';
  }
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
  return state.browser.status;
}

async function openBrowserDrawer() {
  if (isTeammateSession() || state.uiMode === 'simple') return;
  closeMobileOverflowMenu();
  if (window.innerWidth <= 1120) closeMobileDrawers();
  state.browser.open = true;
  state.browser.error = '';
  const drawer = $('browserDrawer');
  if (drawer) drawer.hidden = false;
  $('browserDrawerBtn')?.setAttribute('aria-pressed', 'true');
  $('browserDrawerBtn')?.classList.add('active-toggle');
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
  drawBrowserCanvas();
  await loadBrowserStatus();
}

function closeBrowserDrawer() {
  state.browser.open = false;
  browserDragBox = null;
  const drawer = $('browserDrawer');
  if (drawer) drawer.hidden = true;
  $('browserDrawerBtn')?.setAttribute('aria-pressed', 'false');
  $('browserDrawerBtn')?.classList.remove('active-toggle');
}

function toggleBrowserDrawer() {
  if (isTeammateSession() || state.uiMode === 'simple') return;
  if (state.browser.open) closeBrowserDrawer();
  else openBrowserDrawer();
}

async function openBrowserUrl(rawUrl, viewportOverride = null) {
  if (isTeammateSession() || state.browser.loading) return;
  const url = normalizeBrowserUrl(rawUrl ?? $('browserUrlInput')?.value ?? state.browser.url);
  const viewport = viewportOverride || state.browser.viewport || { width: 1280, height: 800 };
  state.browser.url = url;
  state.browser.viewport = viewport;
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
  try {
    const res = await openBrowserPreview({ url, viewport });
    applyBrowserSnapshot(res, { clearAnnotations: true });
    showToast(`Loaded ${res?.title || url}`, 'success', 2200);
  } catch (err) {
    state.browser.error = err?.message || 'Could not open preview URL';
    showToast(state.browser.error, 'error', 4000);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

async function refreshBrowserPreview() {
  if (isTeammateSession() || state.browser.loading) return;
  if (!state.browser.status?.running && !state.browser.screenshotDataUrl) {
    return openBrowserUrl($('browserUrlInput')?.value || state.browser.url);
  }
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  try {
    const [shotRes, conRes] = await Promise.all([
      getBrowserScreenshot(),
      getBrowserConsole().catch(() => null),
    ]);
    if (conRes && typeof conRes === 'object') {
      if (Array.isArray(conRes.entries)) state.browser.consoleEntries = conRes.entries;
      if (Array.isArray(conRes.network_errors)) state.browser.networkErrors = conRes.network_errors;
    }
    applyBrowserSnapshot(shotRes);
  } catch (err) {
    state.browser.error = err?.message || 'Could not refresh preview';
    showToast(state.browser.error, 'error', 3600);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

async function stopBrowserSession() {
  if (isTeammateSession()) return;
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  try {
    await closeBrowserPreview();
    state.browser.screenshotDataUrl = '';
    state.browser.inspectedElement = null;
    state.browser.cropDataUrl = '';
    state.browser.annotations = [];
    state.browser.consoleEntries = [];
    state.browser.networkErrors = [];
    state.browser.title = '';
    if (state.browser.status) {
      state.browser.status = { ...state.browser.status, running: false, consoleErrorCount: 0, networkErrorCount: 0 };
    }
    syncBrowserCanvasImage('');
    showToast('Headless browser session stopped', 'info', 2200);
  } catch (err) {
    state.browser.error = err?.message || 'Could not stop browser session';
    showToast(state.browser.error, 'error', 3600);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

async function handleBrowserInspectAt(x, y) {
  if (state.browser.loading || !state.browser.screenshotDataUrl) return;
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  try {
    const res = await inspectBrowserAt({ x, y });
    state.browser.inspectedElement = res?.element || { found: false };
    state.browser.cropDataUrl = typeof res?.cropDataUrl === 'string' ? res.cropDataUrl : '';
    if (res?.element?.selector) {
      state.browser.typeSelector = String(res.element.selector);
    }
    if (Array.isArray(res?.consoleErrors) && res.consoleErrors.length) {
      state.browser.consoleEntries = res.consoleErrors;
    }
    drawBrowserCanvas();
  } catch (err) {
    state.browser.error = err?.message || 'Could not inspect element at coordinate';
    showToast(state.browser.error, 'error', 3500);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

async function handleBrowserInteractClick(x, y) {
  if (state.browser.loading || !state.browser.screenshotDataUrl) return;
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  try {
    const res = await clickBrowserPreview({ x, y });
    applyBrowserSnapshot(res);
  } catch (err) {
    state.browser.error = err?.message || 'Could not click preview coordinate';
    showToast(state.browser.error, 'error', 3500);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

async function handleBrowserTypeFormSubmit(form) {
  if (!form || state.browser.loading) return;
  const selector = form.querySelector('input[name="selector"]')?.value?.trim() || '';
  const text = form.querySelector('input[name="text"]')?.value ?? '';
  const clear = form.querySelector('input[name="clear"]')?.checked === true;
  const submit = form.querySelector('input[name="submit"]')?.checked === true;
  if (!selector) {
    showToast('Enter a CSS selector first.', 'info', 2400);
    return;
  }
  state.browser.typeSelector = selector;
  state.browser.typeText = text;
  state.browser.typeClear = clear;
  state.browser.typeSubmit = submit;
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
  try {
    const res = await typeBrowserPreview({ selector, text, clear, submit });
    applyBrowserSnapshot(res);
    showToast(`Typed into ${selector}`, 'success', 2000);
  } catch (err) {
    state.browser.error = err?.message || 'Could not type into selector';
    showToast(state.browser.error, 'error', 3600);
  } finally {
    state.browser.loading = false;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
  }
}

function renumberBrowserAnnotations() {
  state.browser.annotations = (state.browser.annotations || []).map((a, idx) => ({
    ...a,
    num: idx + 1,
  }));
}

function formatBrowserConsoleErrorsNote() {
  const b = state.browser;
  const lines = [];
  if (b.url) lines.push(`Browser errors captured on ${b.url}:`);
  const netErrors = Array.isArray(b.networkErrors) ? b.networkErrors : [];
  if (netErrors.length) {
    lines.push('', `**Network Errors (${netErrors.length}):**`);
    for (const ne of netErrors.slice(-15)) {
      const status = ne?.status != null ? String(ne.status) : 'ERR';
      const method = String(ne?.method || 'GET').toUpperCase();
      lines.push(`- \`${status} ${method}\` ${ne?.url || '(unknown)'}${ne?.error ? ` — ${ne.error}` : ''}`);
    }
  }
  const entries = Array.isArray(b.consoleEntries) ? b.consoleEntries : [];
  const errs = entries.filter((e) => {
    const lvl = String(e?.level || e?.type || '').toLowerCase();
    return lvl === 'error' || lvl === 'exception' || lvl === 'pageerror' || lvl === 'uncaught' || lvl === 'assert';
  });
  const list = errs.length ? errs : entries;
  if (list.length) {
    lines.push('', `**Console (${list.length}):**`);
    for (const entry of list.slice(-20)) {
      const lvl = String(entry?.level || entry?.type || 'log').toUpperCase();
      const txt = String(entry?.text ?? entry?.message ?? '').trim();
      lines.push(`- \`[${lvl}]\` ${txt}`);
    }
  }
  return lines.join('\n').trim() || 'Browser console snapshot attached.';
}

async function handleBrowserSendToChat(kind) {
  if (isTeammateSession() || state.browser.sending) return;
  const b = state.browser;
  const channel = composerChannel() || defaultChannelForWorkspace();
  const to = b.targetAgent ? b.targetAgent : undefined;
  let payload = null;

  if (kind === 'element') {
    if (!b.inspectedElement || b.inspectedElement.found === false) {
      showToast('Click an element on the preview first.', 'info', 2400);
      return;
    }
    payload = {
      channel,
      ...(to ? { to } : {}),
      ...(b.note.trim() ? { note: b.note.trim() } : {}),
      element: b.inspectedElement,
      includeScreenshot: true,
      ...(b.cropDataUrl ? { annotatedImageDataUrl: b.cropDataUrl } : {}),
    };
  } else if (kind === 'annotated') {
    const canvas = $('browserCanvas');
    drawBrowserCanvas();
    let annotatedImageDataUrl = '';
    try {
      annotatedImageDataUrl = canvas ? canvas.toDataURL('image/png') : '';
    } catch {
      annotatedImageDataUrl = b.screenshotDataUrl || '';
    }
    const annotations = (b.annotations || []).map((a, idx) => ({
      num: idx + 1,
      kind: a.kind === 'box' ? 'box' : 'pin',
      x: Math.round(Number(a.x || 0)),
      y: Math.round(Number(a.y || 0)),
      ...(a.kind === 'box' ? { w: Math.round(Number(a.w || 0)), h: Math.round(Number(a.h || 0)) } : {}),
      note: String(a.note || '').trim(),
    }));
    payload = {
      channel,
      ...(to ? { to } : {}),
      ...(b.note.trim() ? { note: b.note.trim() } : {}),
      includeScreenshot: true,
      annotations,
      ...(annotatedImageDataUrl ? { annotatedImageDataUrl } : {}),
    };
  } else if (kind === 'console') {
    payload = {
      channel,
      ...(to ? { to } : {}),
      note: formatBrowserConsoleErrorsNote(),
      includeScreenshot: Boolean(b.screenshotDataUrl),
    };
  }

  if (!payload) return;
  b.sending = true;
  b.error = '';
  renderBrowserInspectorUI();
  try {
    await sendBrowserToChat(payload);
    b.note = '';
    const chDisplay = channelLabel(channel);
    const label =
      kind === 'element'
        ? `Sent element + crop to #${chDisplay}${to ? ` (@${to})` : ''}`
        : kind === 'annotated'
          ? `Posted annotated screenshot to #${chDisplay}${to ? ` (@${to})` : ''}`
          : `Sent browser console errors to #${chDisplay}${to ? ` (@${to})` : ''}`;
    showToast(label, 'success', 2800);
  } catch (err) {
    b.error = err?.message || 'Could not post browser preview to chat';
    showToast(b.error, 'error', 4000);
  } finally {
    b.sending = false;
    renderBrowserInspectorUI();
  }
}

function bindBrowserDrawerEvents() {
  $('browserDrawerBtn')?.addEventListener('click', toggleBrowserDrawer);
  $('closeBrowserDrawerBtn')?.addEventListener('click', closeBrowserDrawer);

  $('browserModeTabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-browser-mode]');
    if (!tab) return;
    const nextMode = tab.dataset.browserMode;
    if (!['inspect', 'annotate', 'interact', 'console'].includes(nextMode)) return;
    state.browser.mode = nextMode;
    browserDragBox = null;
    syncBrowserHeaderAndStage();
    renderBrowserInspectorUI();
    drawBrowserCanvas();
    if (nextMode === 'console' && state.browser.status?.running) {
      getBrowserConsole()
        .then((res) => {
          if (Array.isArray(res?.entries)) state.browser.consoleEntries = res.entries;
          if (Array.isArray(res?.network_errors)) state.browser.networkErrors = res.network_errors;
          syncBrowserHeaderAndStage();
          if (state.browser.mode === 'console') renderBrowserInspectorUI();
        })
        .catch(() => {});
    }
  });

  $('browserUrlForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const vp = parseBrowserViewportPreset($('browserViewportSelect')?.value);
    openBrowserUrl($('browserUrlInput')?.value, vp);
  });

  $('browserViewportSelect')?.addEventListener('change', (e) => {
    const vp = parseBrowserViewportPreset(e.target.value);
    state.browser.viewport = vp;
    if (state.browser.status?.running || state.browser.screenshotDataUrl) {
      openBrowserUrl($('browserUrlInput')?.value || state.browser.url, vp);
    } else {
      syncBrowserHeaderAndStage();
      drawBrowserCanvas();
    }
  });

  $('browserRefreshBtn')?.addEventListener('click', refreshBrowserPreview);
  $('browserStopBtn')?.addEventListener('click', stopBrowserSession);

  // Interactive <canvas> pointer handlers (Inspect, Annotate Pin/Box, Interact Click)
  const canvas = $('browserCanvas');
  if (canvas) {
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !state.browser.screenshotDataUrl) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      const mode = state.browser.mode;
      if (mode === 'annotate' && state.browser.annotateTool === 'box') {
        browserDragBox = { startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y };
        canvas.setPointerCapture?.(e.pointerId);
        drawBrowserCanvas();
        e.preventDefault();
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!browserDragBox) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      browserDragBox.curX = pt.x;
      browserDragBox.curY = pt.y;
      drawBrowserCanvas();
    });

    const finishBoxDrag = (e) => {
      if (!browserDragBox) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      const bx = Math.min(browserDragBox.startX, pt.x);
      const by = Math.min(browserDragBox.startY, pt.y);
      const bw = Math.abs(pt.x - browserDragBox.startX);
      const bh = Math.abs(pt.y - browserDragBox.startY);
      browserDragBox = null;
      try {
        canvas.releasePointerCapture?.(e.pointerId);
      } catch {
        /* ignore */
      }
      const nextNum = (state.browser.annotations || []).length + 1;
      if (bw >= 8 && bh >= 8) {
        state.browser.annotations.push({ num: nextNum, kind: 'box', x: bx, y: by, w: bw, h: bh, note: '' });
      } else {
        state.browser.annotations.push({ num: nextNum, kind: 'pin', x: pt.x, y: pt.y, note: '' });
      }
      renumberBrowserAnnotations();
      syncBrowserHeaderAndStage();
      renderBrowserInspectorUI();
      drawBrowserCanvas();
      const idx = state.browser.annotations.length - 1;
      $('browserInspectorPane')?.querySelector(`[data-annotation-note-idx="${idx}"]`)?.focus();
    };
    canvas.addEventListener('pointerup', finishBoxDrag);
    canvas.addEventListener('pointercancel', () => {
      if (!browserDragBox) return;
      browserDragBox = null;
      drawBrowserCanvas();
    });

    canvas.addEventListener('click', (e) => {
      if (!state.browser.screenshotDataUrl) return;
      const mode = state.browser.mode;
      if (mode === 'annotate' && state.browser.annotateTool === 'box') return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      if (mode === 'inspect') {
        handleBrowserInspectAt(pt.x, pt.y);
      } else if (mode === 'interact') {
        handleBrowserInteractClick(pt.x, pt.y);
      } else if (mode === 'annotate' && state.browser.annotateTool === 'pin') {
        const nextNum = (state.browser.annotations || []).length + 1;
        state.browser.annotations.push({ num: nextNum, kind: 'pin', x: pt.x, y: pt.y, note: '' });
        renumberBrowserAnnotations();
        syncBrowserHeaderAndStage();
        renderBrowserInspectorUI();
        drawBrowserCanvas();
        const idx = state.browser.annotations.length - 1;
        $('browserInspectorPane')?.querySelector(`[data-annotation-note-idx="${idx}"]`)?.focus();
      }
    });
  }

  // Delegated lower inspector pane interactions
  const pane = $('browserInspectorPane');
  if (pane) {
    pane.addEventListener('input', (e) => {
      const noteInp = e.target.closest('[data-browser-note-input]');
      if (noteInp) {
        state.browser.note = noteInp.value;
        return;
      }
      const annInp = e.target.closest('[data-annotation-note-idx]');
      if (annInp) {
        const idx = Number(annInp.dataset.annotationNoteIdx);
        if (state.browser.annotations[idx]) {
          state.browser.annotations[idx].note = annInp.value;
        }
        return;
      }
      const typeForm = e.target.closest('[data-browser-type-form]');
      if (typeForm) {
        if (e.target.name === 'selector') state.browser.typeSelector = e.target.value;
        if (e.target.name === 'text') state.browser.typeText = e.target.value;
      }
    });

    pane.addEventListener('change', (e) => {
      const typeForm = e.target.closest('[data-browser-type-form]');
      if (typeForm) {
        if (e.target.name === 'clear') state.browser.typeClear = Boolean(e.target.checked);
        if (e.target.name === 'submit') state.browser.typeSubmit = Boolean(e.target.checked);
      }
    });

    pane.addEventListener('submit', (e) => {
      const typeForm = e.target.closest('[data-browser-type-form]');
      if (!typeForm) return;
      e.preventDefault();
      handleBrowserTypeFormSubmit(typeForm);
    });

    pane.addEventListener('click', async (e) => {
      const copySelBtn = e.target.closest('[data-browser-copy-selector]');
      if (copySelBtn) {
        await copyToClipboard(copySelBtn.dataset.browserCopySelector, 'CSS selector copied');
        return;
      }
      const targetBtn = e.target.closest('[data-browser-target]');
      if (targetBtn) {
        state.browser.targetAgent = targetBtn.dataset.browserTarget || '';
        renderBrowserInspectorUI();
        return;
      }
      const toolBtn = e.target.closest('[data-annotate-tool]');
      if (toolBtn) {
        state.browser.annotateTool = toolBtn.dataset.annotateTool === 'box' ? 'box' : 'pin';
        browserDragBox = null;
        renderBrowserInspectorUI();
        drawBrowserCanvas();
        return;
      }
      if (e.target.closest('[data-annotate-undo]')) {
        if (state.browser.annotations.length) {
          state.browser.annotations.pop();
          renumberBrowserAnnotations();
          syncBrowserHeaderAndStage();
          renderBrowserInspectorUI();
          drawBrowserCanvas();
        }
        return;
      }
      if (e.target.closest('[data-annotate-clear]')) {
        if (state.browser.annotations.length) {
          state.browser.annotations = [];
          syncBrowserHeaderAndStage();
          renderBrowserInspectorUI();
          drawBrowserCanvas();
        }
        return;
      }
      const removeAnnBtn = e.target.closest('[data-annotation-remove-idx]');
      if (removeAnnBtn) {
        const idx = Number(removeAnnBtn.dataset.annotationRemoveIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < state.browser.annotations.length) {
          state.browser.annotations.splice(idx, 1);
          renumberBrowserAnnotations();
          syncBrowserHeaderAndStage();
          renderBrowserInspectorUI();
          drawBrowserCanvas();
        }
        return;
      }
      const sendBtn = e.target.closest('[data-browser-send]');
      if (sendBtn) {
        await handleBrowserSendToChat(sendBtn.dataset.browserSend);
      }
    });
  }
}

// ---------- 2-Pane Split View (Mod+\) ----------

async function loadSplitRoomMessages() {
  const ch = state.splitChannel || workspaceChannels().find((c) => !c.archived && c.name !== state.channel)?.name || state.channel;
  state.splitChannel = ch;
  try {
    const qs = new URLSearchParams({ channel: ch, limit: '50', mark_read: 'false', workspace_id: state.workspaceId || 'default' });
    const res = await api(`/api/messages?${qs.toString()}`);
    state.splitMessages = Array.isArray(res?.messages) ? res.messages : [];
  } catch {
    state.splitMessages = [];
  }
  renderSplitPane();
}

function renderSplitPane() {
  const grid = $('chatStageGrid');
  const pane = $('splitPane');
  const body = $('splitPaneBody');
  const chSel = $('splitChannelSelect');
  if (!grid || !pane || !body) return;
  const active = state.splitMode !== 'off' && state.uiMode !== 'simple' && state.view === 'chat';
  grid.classList.toggle('is-split', active);
  pane.classList.toggle('hidden', !active);
  $('splitViewBtn')?.classList.toggle('active-toggle', active);
  $('splitViewBtn')?.setAttribute('aria-pressed', String(active));
  if (!active) return;

  pane.querySelectorAll('[data-split-tab]').forEach((btn) => {
    const isCur = btn.dataset.splitTab === state.splitMode;
    btn.classList.toggle('active', isCur);
    btn.setAttribute('aria-pressed', String(isCur));
  });
  if (chSel) {
    chSel.classList.toggle('hidden', state.splitMode !== 'room');
    if (state.splitMode === 'room') {
      const chs = workspaceChannels().filter((c) => !c.archived);
      chSel.innerHTML = chs
        .map((c) => `<option value="${escHtml(c.name)}"${c.name === state.splitChannel ? ' selected' : ''}>#${escHtml(c.display_name || c.name)}</option>`)
        .join('');
    }
  }
  if (state.splitMode === 'room') {
    body.innerHTML = `<div class="split-room-feed">${renderMessageFeed(state.splitMessages, { ...state, channel: state.splitChannel })}</div>`;
    body.scrollTop = body.scrollHeight;
  } else if (state.splitMode === 'diff') {
    renderDiffDrawerUI();
  } else if (state.splitMode === 'terminal') {
    renderTerminalDrawerUI();
  }
}

async function setSplitMode(mode, { persist = true } = {}) {
  const next = state.uiMode === 'simple' ? 'off' : ['off', 'room', 'diff', 'terminal'].includes(mode) ? mode : 'off';
  state.splitMode = persist ? saveSplitMode(window.localStorage, next) : next;
  if (next === 'diff' && state.diffOpen) closeDiffDrawer();
  renderSplitPane();
  renderTerminalDrawerUI();
  renderWorkspaceGitBar();
  if (next === 'room') await loadSplitRoomMessages();
  else if (next === 'diff') await refreshDiffDrawer({ loadAux: true });
  else if (next === 'terminal') await loadTerminalData();
}

function toggleSplitView() {
  if (state.uiMode === 'simple') return;
  if (state.view !== 'chat') switchView('chat');
  if (state.splitMode !== 'off') setSplitMode('off');
  else setSplitMode(state.gitStatus?.isGit ? 'diff' : 'room');
}

// ---------- Visible Editable Prompt Queue Strip ----------

function renderPromptQueueUI() {
  const el = $('promptQueueStrip');
  if (!el) return;
  if (state.uiMode === 'simple' || state.view !== 'chat') {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const snap = runnerSnapshot();
  const html = renderPromptQueueStrip(snap.queues || {}, { editingQueueKey: state.editingQueueKey });
  if (!html) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.innerHTML = html;
  el.classList.remove('hidden');
}

async function sendAllQueuedPromptsForAgent(agentId, triggerBtn = null) {
  const aid = String(agentId || '').trim();
  if (!aid) return;
  const items = (runnerSnapshot().queues?.[aid] || []).slice();
  const { count, combinedText, ids } = combineQueuedPrompts(items);
  if (count === 0 || !combinedText) return;

  const targetChannel = items.find((it) => it?.channel)?.channel || composerChannel() || defaultChannelForWorkspace();
  const sender = state.currentSender || state.publicConfig.defaultHuman || 'human';
  const escapedAid = aid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alreadyMentions = new RegExp(`(^|\\s)@${escapedAid}(?=\\b|\\s|$)`, 'i').test(combinedText);
  const body = alreadyMentions ? combinedText : `@${aid}\n\n${combinedText}`;

  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const deleteIds = ids.length ? ids : items.map((it) => it?.id).filter((id) => id != null && String(id) !== '');
    for (const id of deleteIds) {
      await removeQueuedTurn(aid, id);
    }
    await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({
        channel: targetChannel,
        sender,
        to: [aid],
        kind: 'chat',
        body,
        delivery_mode: 'steer',
        wake: true,
      }),
    });
    state.editingQueueKey = null;
    renderPromptQueueUI();
    showToast(`Sent ${count} queued prompts together to @${aid}`, 'success', 2800);
  } catch (err) {
    showToast(err?.message || `Could not send queued prompts to @${aid}`, 'error');
  } finally {
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
  }
}

function bindPromptQueueEvents() {
  const el = $('promptQueueStrip');
  if (!el) return;
  el.addEventListener('click', async (e) => {
    const sendAllBtn = e.target.closest('[data-send-all-queue-agent]');
    if (sendAllBtn) {
      await sendAllQueuedPromptsForAgent(sendAllBtn.dataset.sendAllQueueAgent, sendAllBtn);
      return;
    }
    const editBtn = e.target.closest('[data-queue-edit]');
    if (editBtn) {
      state.editingQueueKey = editBtn.dataset.queueEdit;
      renderPromptQueueUI();
      el.querySelector('.queue-edit-form input')?.focus();
      return;
    }
    if (e.target.closest('[data-queue-cancel-edit]')) {
      state.editingQueueKey = null;
      renderPromptQueueUI();
      return;
    }
    const modeBtn = e.target.closest('[data-queue-toggle-mode]');
    if (modeBtn) {
      const nextMode = modeBtn.dataset.mode === 'steer' ? 'queue' : 'steer';
      try {
        await updateQueuedTurn(modeBtn.dataset.queueToggleMode, modeBtn.dataset.queueItem, { mode: nextMode });
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const moveBtn = e.target.closest('[data-queue-move]');
    if (moveBtn) {
      const aid = moveBtn.dataset.queueMove;
      const itemId = moveBtn.dataset.queueItem;
      const dir = Number(moveBtn.dataset.dir || 0);
      const list = (runnerSnapshot().queues?.[aid] || []).slice();
      const idx = list.findIndex((x) => String(x.id) === String(itemId));
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
      const [moved] = list.splice(idx, 1);
      list.splice(targetIdx, 0, moved);
      try {
        await reorderAgentQueue(aid, list.map((x) => x.id));
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const rmBtn = e.target.closest('[data-queue-remove]');
    if (rmBtn) {
      try {
        await removeQueuedTurn(rmBtn.dataset.queueRemove, rmBtn.dataset.queueItem);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });
  el.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-queue-edit-form]');
    if (!form) return;
    e.preventDefault();
    const text = form.querySelector('input[name="text"]')?.value?.trim() || '';
    if (!text) return;
    try {
      await updateQueuedTurn(form.dataset.queueEditForm, form.dataset.queueItem, { text });
      state.editingQueueKey = null;
      renderPromptQueueUI();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ---------- Any-File Attachments & Workspace Skills ----------

function renderFileAttachmentsDraft() {
  const el = $('fileAttachDraft');
  if (!el) return;
  if (!state.fileAttachments.length) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const chips = state.fileAttachments
    .map(
      (f, idx) => `<span class="diff-chip file-attach-chip">
        ${iconSvg('paperclip')}
        <span>${escHtml(f.filename)}</span>
        <span class="mono-meta">${f.uploading ? 'uploading…' : f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`}</span>
        <button type="button" class="diff-chip-remove" data-remove-file-attach="${idx}" aria-label="Remove ${escHtml(f.filename)}">&times;</button>
      </span>`,
    )
    .join('');
  el.innerHTML = `<div class="diff-chips-list">${chips}</div>`;
  el.classList.remove('hidden');
}

function clearFileAttachments() {
  state.fileAttachments = [];
  renderFileAttachmentsDraft();
}

async function attachAnyFiles(fileList, target = 'room') {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const images = files.filter((f) => ALLOWED_IMAGE_TYPES.has(f.type));
  const others = files.filter((f) => !ALLOWED_IMAGE_TYPES.has(f.type));
  if (images.length) attachImageFiles(images, target);
  if (!others.length || target !== 'room') return;

  for (const file of others.slice(0, 6)) {
    if (file.size > 5 * 1024 * 1024) {
      showToast(`${file.name} exceeds the 5 MB attachment limit.`, 'error');
      continue;
    }
    const entry = { id: null, filename: file.name, mime: file.type || 'application/octet-stream', size: file.size, uploading: true };
    state.fileAttachments.push(entry);
    renderFileAttachmentsDraft();
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      const res = await api('/api/attachments', {
        method: 'POST',
        body: JSON.stringify({
          workspace_id: state.workspaceId || 'default',
          filename: file.name,
          mime: file.type || 'text/plain',
          data: b64,
          content_base64: b64,
        }),
      });
      const att = res?.attachment || res;
      entry.id = att.id;
      entry.text_preview = att.text_preview || '';
      entry.uploading = false;
      renderFileAttachmentsDraft();
    } catch (err) {
      state.fileAttachments = state.fileAttachments.filter((x) => x !== entry);
      renderFileAttachmentsDraft();
      showToast(`Upload failed (${file.name}): ${err.message}`, 'error');
    }
  }
}

async function loadWorkspaceSkills() {
  try {
    const res = await api(`/api/skills?workspace=${encodeURIComponent(state.workspaceId || 'default')}`);
    state.skills = Array.isArray(res?.skills) ? res.skills : [];
  } catch {
    state.skills = [];
  }
}

// ---------- Automations / Routines / Cron Inbox / Skills View ----------

function renderAutomationsUI() {
  const el = $('viewAutomations');
  if (!el || state.view !== 'automations') return;
  el.innerHTML = renderAutomationsView({
    activeTab: state.automationsTab,
    automations: state.automations,
    runs: state.automationRuns,
    skills: state.skills,
    channels: workspaceChannels(),
    agents: runnerSnapshot().agents || [],
    showCreateForm: state.automationsShowForm,
    showSkillForm: state.skillsShowForm,
    loading: state.automationsLoading,
  });
}

async function loadAutomationsData() {
  state.automationsLoading = true;
  renderAutomationsUI();
  const wsQs = encodeURIComponent(state.workspaceId || 'default');
  try {
    const [autoRes, runsRes, skillsRes] = await Promise.all([
      api(`/api/automations?workspace=${wsQs}`).catch(() => null),
      api('/api/automations/runs?limit=50').catch(() => null),
      api(`/api/skills?workspace=${wsQs}`).catch(() => null),
    ]);
    if (Array.isArray(autoRes?.automations)) state.automations = autoRes.automations;
    if (Array.isArray(runsRes?.runs)) state.automationRuns = runsRes.runs;
    if (Array.isArray(skillsRes?.skills)) state.skills = skillsRes.skills;
  } finally {
    state.automationsLoading = false;
    renderAutomationsUI();
  }
}

function bindAutomationsEvents() {
  const el = $('viewAutomations');
  if (!el) return;
  el.addEventListener('change', (e) => {
    const trig = e.target.closest('[data-auto-trigger-type]');
    if (trig) {
      const form = trig.closest('form');
      form?.querySelector('[data-auto-field-cron]')?.classList.toggle('hidden', trig.value !== 'cron');
      form?.querySelector('[data-auto-field-watch]')?.classList.toggle('hidden', trig.value !== 'file_watch');
      form?.querySelector('[data-auto-field-hook]')?.classList.toggle('hidden', trig.value !== 'hook');
      return;
    }
    const act = e.target.closest('[data-auto-action-type]');
    if (act) {
      const form = act.closest('form');
      const isCmd = act.value === 'command';
      form?.querySelector('[data-auto-field-agent]')?.classList.toggle('hidden', isCmd);
      form?.querySelector('[data-auto-field-prompt]')?.classList.toggle('hidden', isCmd);
      form?.querySelector('[data-auto-field-command]')?.classList.toggle('hidden', !isCmd);
    }
  });
  el.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-auto-tab]');
    if (tab) {
      state.automationsTab = tab.dataset.autoTab;
      renderAutomationsUI();
      return;
    }
    if (e.target.closest('[data-auto-refresh]')) {
      await loadAutomationsData();
      return;
    }
    const toggleAuto = e.target.closest('[data-auto-toggle-form]');
    if (toggleAuto) {
      state.automationsShowForm = toggleAuto.dataset.autoToggleForm === '1';
      renderAutomationsUI();
      return;
    }
    const toggleSkill = e.target.closest('[data-skill-toggle-form]');
    if (toggleSkill) {
      state.skillsShowForm = toggleSkill.dataset.skillToggleForm === '1';
      renderAutomationsUI();
      return;
    }
    const runBtn = e.target.closest('[data-auto-run]');
    if (runBtn) {
      runBtn.disabled = true;
      try {
        await api(`/api/automations/${encodeURIComponent(runBtn.dataset.autoRun)}/run`, { method: 'POST', body: '{}' });
        showToast('Routine triggered', 'success');
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
        if (runBtn.isConnected) runBtn.disabled = false;
      }
      return;
    }
    const enBtn = e.target.closest('[data-auto-toggle-enabled]');
    if (enBtn) {
      const next = enBtn.dataset.enabled !== '1';
      try {
        await api(`/api/automations/${encodeURIComponent(enBtn.dataset.autoToggleEnabled)}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: next }),
        });
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const delAuto = e.target.closest('[data-auto-delete]');
    if (delAuto) {
      if (!armDestructiveButton(delAuto)) return;
      try {
        await api(`/api/automations/${encodeURIComponent(delAuto.dataset.autoDelete)}`, { method: 'DELETE' });
        showToast('Routine deleted', 'info');
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const useSkill = e.target.closest('[data-skill-use]');
    if (useSkill) {
      switchView('chat');
      const box = $('msgInput');
      box.value = `/${useSkill.dataset.skillUse} `;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      return;
    }
    const delSkill = e.target.closest('[data-skill-delete]');
    if (delSkill) {
      if (!armDestructiveButton(delSkill)) return;
      try {
        await api(`/api/skills/${encodeURIComponent(delSkill.dataset.skillDelete)}`, { method: 'DELETE' });
        showToast('Skill removed', 'info');
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const jumpSeq = e.target.closest('[data-jump-seq]');
    if (jumpSeq) {
      switchView('chat');
      jumpToMessage(Number(jumpSeq.dataset.jumpSeq));
    }
  });
  el.addEventListener('submit', async (e) => {
    const autoForm = e.target.closest('[data-auto-create-form]');
    if (autoForm) {
      e.preventDefault();
      const fd = new FormData(autoForm);
      const payload = {
        workspace_id: state.workspaceId || 'default',
        name: String(fd.get('name') || '').trim(),
        trigger_type: String(fd.get('trigger_type') || 'cron'),
        cron_expr: String(fd.get('cron_expr') || '').trim(),
        watch_glob: String(fd.get('watch_glob') || '').trim(),
        hook_event: String(fd.get('hook_event') || '').trim(),
        action_type: String(fd.get('action_type') || 'agent'),
        channel: String(fd.get('channel') || composerChannel() || 'general'),
        agent_id: String(fd.get('agent_id') || '').trim(),
        prompt: String(fd.get('prompt') || '').trim(),
        command: String(fd.get('command') || '').trim(),
        worktree: autoForm.querySelector('input[name="worktree"]')?.checked === true,
      };
      try {
        await api('/api/automations', { method: 'POST', body: JSON.stringify(payload) });
        state.automationsShowForm = false;
        showToast(`Created routine "${payload.name}"`, 'success');
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const skillForm = e.target.closest('[data-skill-create-form]');
    if (skillForm) {
      e.preventDefault();
      const fd = new FormData(skillForm);
      const payload = {
        workspace_id: state.workspaceId || 'default',
        name: String(fd.get('name') || '').trim(),
        description: String(fd.get('description') || '').trim(),
        prompt: String(fd.get('prompt') || '').trim(),
        kind: 'skill',
      };
      try {
        await api('/api/skills', { method: 'POST', body: JSON.stringify(payload) });
        state.skillsShowForm = false;
        showToast(`Saved skill /${payload.name}`, 'success');
        await loadAutomationsData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });
}

// ---------- Turn Actions Dialog (Rewind, Fork, Save Skill, New Worktree) ----------

function openTurnActionDialog({ title, desc, bodyHtml, onSubmit }) {
  const dlg = $('turnActionDialog');
  if (!dlg) return;
  $('turnActionTitle').textContent = title;
  $('turnActionDesc').textContent = desc || '';
  const body = $('turnActionBody');
  body.innerHTML = bodyHtml;
  const form = body.querySelector('form');
  if (form && typeof onSubmit === 'function') {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await onSubmit(form);
      if (ok !== false && form.isConnected) dlg.close();
    });
  }
  body.querySelector('[data-cancel-turn-action]')?.addEventListener('click', () => dlg.close());
  if (!dlg.open) dlg.showModal();
  body.querySelector('input, select, textarea, button')?.focus();
  return form;
}

function openRewindDialog(seq, checkpointRef = '') {
  const ch = composerChannel();
  const inWorktree = Boolean(state.channelWorktrees[ch]?.worktree_path);
  openTurnActionDialog({
    title: `Rewind to #${seq}`,
    desc: 'Roll back the conversation history to this turn and pre-fill your composer with the prompt.',
    bodyHtml: `<form class="turn-action-form">
      <label class="check-row"><input type="radio" name="mode" value="chat" checked /><span><strong>Rewind chat only</strong> (keep current files on disk)</span></label>
      <label class="check-row"><input type="radio" name="mode" value="files_and_chat"${checkpointRef ? '' : ' disabled'} /><span><strong>Rewind files + chat</strong>${checkpointRef ? (inWorktree ? ' (isolated worktree checkpoint)' : ' (requires isolated worktree or confirmation)') : ' (no git checkpoint on this turn)'}</span></label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Rewind</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const mode = form.querySelector('input[name="mode"]:checked')?.value || 'chat';
      try {
        const res = await api('/api/git/checkpoints/rewind', {
          method: 'POST',
          body: JSON.stringify({
            channel: ch,
            workspace: state.workspaceId,
            ref: checkpointRef || undefined,
            mode,
            up_to_seq: seq,
          }),
        });
        await loadMessages();
        const revertedPrompt = res?.reverted_prompt || res?.prompt || '';
        if (revertedPrompt) {
          const box = $('msgInput');
          box.value = revertedPrompt;
          syncComposerRows(box, 2, 8);
          persistCurrentDraft(ch);
          box.focus();
        }
        showToast(mode === 'files_and_chat' ? `Rewound files and chat to #${seq}` : `Rewound chat to #${seq}`, 'success');
        if (state.diffOpen) refreshDiffDrawer();
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      }
    },
  });
}

function openForkDialog(seq) {
  const ch = composerChannel();
  const suggested = `${channelLabel(ch)}-fork-${seq}`;
  openTurnActionDialog({
    title: `Fork room from #${seq}`,
    desc: 'Branch this conversation up to this turn into a new room to try another model or approach.',
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label">
        <span>New room name</span>
        <input class="field-input mono-input" name="name" type="text" required maxlength="64" value="${escHtml(suggested)}" />
      </label>
      ${state.gitStatus?.isGit ? '<label class="check-row"><input type="checkbox" name="worktree" /><span>Also create an isolated Git worktree for the forked room</span></label>' : ''}
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Fork room</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const name = form.querySelector('input[name="name"]')?.value?.trim() || suggested;
      const worktree = form.querySelector('input[name="worktree"]')?.checked === true;
      try {
        const res = await api(`/api/channels/${encodeURIComponent(ch)}/fork`, {
          method: 'POST',
          body: JSON.stringify({ up_to_seq: seq, name, worktree, workspace_id: state.workspaceId }),
        });
        await refreshChannels();
        const target = res?.channel?.name || res?.channel || name;
        if (target) selectChannel(target);
        showToast(`Forked #${channelLabel(ch)} into #${channelLabel(target)}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      }
    },
  });
}

function openPrReview(num, agent, scope, { pr, review }) {
  const { items, warnings } = review;
  const key = prDraftKey();
  const labels = { check: 'Failed check', thread: 'Open discussion', comment: 'Comment' };
  const form = openTurnActionDialog({
    title: `Review feedback for PR #${num}`,
    desc: [scope.repo, pr.headRefName, pr.title].filter(Boolean).join(' · '),
    bodyHtml: `<form class="turn-action-form pr-review-form">
      ${warnings.map((w) => `<p class="review-note">${escHtml(w)}</p>`).join('')}
      ${items.length ? `<div class="pr-review-items" role="group" aria-label="Choose feedback">
        ${items.map((item, i) => `<label class="check-row">
          <input type="checkbox" name="item" value="${i}"${item.kind === 'check' ? ' checked' : ''}>
          <span><small>${labels[item.kind]}</small><strong>${escHtml(item.label)}</strong>
          <span>${escHtml(item.detail)}</span></span>
        </label>`).join('')}
      </div>
      <details><summary>Preview selection</summary><pre class="review-preview" tabindex="0"></pre></details>
      <p class="review-note" role="status"></p>` : '<p class="review-note">No feedback items returned for this PR.</p>'}
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action>Close</button>
        ${items.length ? '<button type="button" class="btn-secondary btn-sm" data-copy>Copy</button>' : ''}
        ${agent && items.length ? `<button type="submit" class="btn-primary btn-sm">Post to @${escHtml(agent)}</button>` : ''}
      </div>
    </form>`,
    async onSubmit() {
      if (!send || send.disabled) return false;
      if (key !== prDraftKey() || !availableGitHubAgents().includes(agent)) {
        note.textContent = 'The room or recipient changed. Reopen this review.';
        return false;
      }
      const selection = selected();
      form.inert = true;
      try {
        const result = await sendPrFeedback(num, { ...scope, agent, selection, review_id: review.id });
        if (!result.ok) throw new Error(result.error || 'Could not post feedback.');
        showToast(`Posted PR #${num} feedback in #${channelLabel(scope.channel)}`, 'success');
        return true;
      } catch (err) {
        note.classList.add('is-error');
        note.textContent = err.message;
        return false;
      } finally {
        form.inert = false;
      }
    },
  });
  const send = form.querySelector('[type=submit]');
  if (!items.length) return;
  const copy = form.querySelector('[data-copy]');
  const note = form.querySelector('[role=status]');
  const preview = form.querySelector('pre');
  const selected = () => [...form.querySelectorAll('input:checked')].map((el) => Number(el.value));
  function update() {
    const selection = selected();
    const message = prReviewMessage(review, selection);
    preview.textContent = message;
    copy.disabled = !message;
    if (send) send.disabled = !message || message.length > 16000;
    note.classList.toggle('is-error', message.length > 16000);
    note.textContent = message.length > 16000 ? 'Choose fewer items to post or copy the full selection.'
      : !message ? 'Select a check or comment to continue.'
      : selection.length + ' selected.' + (agent ? ` Posting shares these items in #${channelLabel(scope.channel)}.` : '');
  }
  copy.addEventListener('click', async () => {
    if (!await copyToClipboard(preview.textContent, 'Copied PR feedback')) {
      form.querySelector('details').open = true;
      preview.focus();
      window.getSelection().selectAllChildren(preview);
      note.textContent = 'Clipboard unavailable. Copy the selected text manually.';
    }
  });
  form.addEventListener('change', update);
  update();
}

function handoffScope() {
  const root = state.threadData?.root;
  if (root) return { channel: root.channel, reply_to: root.seq };
  return { channel: composerChannel(), reply_to: state.replyTo || undefined };
}

async function executeThreadHandoff({ to_agent, prompt = '', context_id }, scope = handoffScope()) {
  if (isTeammateSession()) {
    showToast('Only the workspace owner can hand off work.', 'error');
    return false;
  }
  const result = await handoffAgentRun({ ...scope, to_agent, prompt, context_id });
  if (!result?.queued) throw new Error(`Could not queue the handoff to @${to_agent}. ${result?.reason || 'Try again.'}`);
  showToast(`Handoff queued for @${to_agent}`, 'success', 3600);
  return true;
}

function openHandoffDialog(scope = handoffScope()) {
  if (isTeammateSession()) return;
  const { channel, reply_to } = scope;
  const targets = eligibleManagedAgents(channel).filter(({ config }) => config.id !== scope.from_agent);
  const title = reply_to ? `Hand off thread #${reply_to}` : `Hand off #${channelLabel(channel)}`;
  let contextId;
  let contextText = '';
  let revision = 0;
  const form = openTurnActionDialog({
    title,
    desc: reply_to
      ? `Review the history from this thread in #${channelLabel(channel)}. Other runs will keep working.`
      : 'This includes recent messages across the channel. Open a thread to narrow the history.',
    bodyHtml: `<form class="turn-action-form">
      <div class="handoff-options">
        <label class="field-label">
        <span>Destination</span>
        <select class="field-select" name="to_agent">
          ${targets.map(({ config: c }) => `<option value="${escHtml(c.id)}">@${escHtml(c.id)} · ${escHtml(c.model || c.provider)}</option>`).join('')}
          <option value="">Copy for another app</option>
        </select>
        </label>
        <label class="field-label">
          <span>History</span>
          <select class="field-select" name="history">
            <option value="full">${reply_to ? 'Goal + recent replies' : 'Recent messages'}</option>
            <option value="compact">${reply_to ? 'Goal + last 5 replies' : 'Last 5 messages'}</option>
          </select>
        </label>
      </div>
      <label class="check-row"><input type="checkbox" name="work" ${targets.length ? 'checked' : ''}>Include workspace claims and recorded file changes</label>
      <div class="review-heading"><strong>Handoff context</strong>
        <button type="button" class="btn-secondary btn-xs" data-refresh>Refresh</button>
      </div>
      <pre class="review-preview" tabindex="0" aria-label="Handoff context"></pre>
      <p class="review-note" role="status"></p>
      <label class="field-label">
        <span>Instructions (optional)</span>
        <textarea class="field-textarea" name="prompt" rows="3" maxlength="16000" placeholder="What should the next agent check or finish?"></textarea>
      </label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action>Cancel</button>
        <button type="submit" class="btn-primary btn-sm" disabled>Hand off</button>
      </div>
    </form>`,
    async onSubmit() {
      if (!contextId || submit.disabled) return false;
      submit.disabled = select.disabled = refresh.disabled = work.disabled = history.disabled = form.elements.prompt.disabled = true;
      try {
        const prompt = form.elements.prompt.value.trim();
        if (!select.value) {
          const text = contextText + (prompt ? '\n\nNext instructions:\n' + prompt : '');
          if (!await copyToClipboard(text, 'Handoff copied')) {
            preview.textContent = text;
            preview.focus();
            const range = document.createRange();
            range.selectNodeContents(preview);
            window.getSelection().removeAllRanges();
            window.getSelection().addRange(range);
            status.textContent = 'Clipboard unavailable. Copy the selected text manually.';
            return false;
          }
          return true;
        }
        return await executeThreadHandoff({ to_agent: select.value, prompt, context_id: contextId }, options());
      } catch (err) {
        if (err.status === 409) contextId = null;
        status.textContent = err.message;
        status.classList.add('is-error');
        return false;
      } finally {
        select.disabled = refresh.disabled = work.disabled = history.disabled = form.elements.prompt.disabled = false;
        submit.disabled = !contextId;
      }
    },
  });
  const select = form.elements.to_agent;
  const work = form.elements.work;
  const history = form.elements.history;
  const options = () => ({ ...scope, compact: history.value === 'compact', include_work: work.checked });
  const preview = form.querySelector('pre');
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const refresh = form.querySelector('[data-refresh]');
  async function loadPreview() {
    const request = ++revision;
    contextId = null;
    submit.disabled = true;
    submit.textContent = select.value ? 'Hand off' : 'Copy handoff';
    status.classList.remove('is-error');
    status.textContent = 'Preparing context…';
    contextText = preview.textContent = '';
    try {
      const data = select.value
        ? await handoffAgentRun({ ...options(), to_agent: select.value }, { preview: true })
        : await api('/api/handoff/brief', { method: 'POST', body: JSON.stringify(options()) });
      if (request !== revision || !form.isConnected) return;
      if (!data.context || (select.value && !data.context_id)) throw new Error('No preview available. Refresh before handing off.');
      contextId = data.context_id || 'clipboard';
      contextText = preview.textContent = data.context;
      preview.scrollTop = 0;
      const notice = select.value
        ? 'The agent also uses its session and saved memory. Your instructions appear in the channel.'
        : 'Review for private details. Copying includes your instructions and starts no runs.';
      status.textContent = `${data.context_chars.toLocaleString()} characters. ${notice}`;
      submit.disabled = false;
    } catch (err) {
      if (request !== revision) return;
      status.classList.add('is-error');
      status.textContent = err.message;
    }
  }
  select.addEventListener('change', () => {
    work.checked = Boolean(select.value);
    loadPreview();
  });
  work.addEventListener('change', loadPreview);
  history.addEventListener('change', loadPreview);
  form.elements.prompt.addEventListener('input', () => {
    if (!select.value && preview.textContent !== contextText) {
      preview.textContent = contextText;
      status.textContent = 'Copy again to include your updated instructions.';
    }
  });
  refresh.addEventListener('click', loadPreview);
  loadPreview();
}

function openSaveSkillDialog(seq) {
  const m = state.messages.find((x) => Number(x.seq) === Number(seq));
  const defaultName = (m?.subject || `turn-${seq}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `skill-${seq}`;
  openTurnActionDialog({
    title: `Save #${seq} as Skill`,
    desc: 'Save this reply as a SKILL.md file. Reuse it through slash commands or MCP in your connected apps.',
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label">
        <span>Skill name (slash slug)</span>
        <input class="field-input mono-input" name="name" type="text" required maxlength="64" value="${escHtml(defaultName)}" />
      </label>
      <label class="field-label">
        <span>Short description</span>
        <input class="field-input" name="description" type="text" maxlength="160" placeholder="When should agents invoke this skill?" />
      </label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Save Skill</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const name = form.querySelector('input[name="name"]')?.value?.trim() || defaultName;
      const description = form.querySelector('input[name="description"]')?.value?.trim() || '';
      try {
        await api(`/api/messages/${encodeURIComponent(seq)}/save-skill`, {
          method: 'POST',
          body: JSON.stringify({ name, description, kind: 'skill', workspace_id: state.workspaceId }),
        });
        await loadWorkspaceSkills();
        showToast(`Saved skill /${name}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      }
    },
  });
}

function openNewWorktreeQuickDialog() {
  const ch = composerChannel();
  const slugDefault = channelLabel(ch).replace(/[^a-z0-9_-]/gi, '-').slice(0, 32) || 'feature';
  openTurnActionDialog({
    title: 'New isolated worktree',
    desc: `Create an isolated Git branch and bind #${channelLabel(ch)} to it so agents work without disturbing your main tree.`,
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label">
        <span>Worktree slug</span>
        <input class="field-input mono-input" name="slug" type="text" required maxlength="48" value="${escHtml(slugDefault)}" />
      </label>
      <label class="field-label">
        <span>Base branch (optional)</span>
        <input class="field-input mono-input" name="base" type="text" maxlength="64" placeholder="${escHtml(state.gitStatus?.branch || 'current HEAD')}" />
      </label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Create &amp; Bind</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const slug = form.querySelector('input[name="slug"]')?.value?.trim() || slugDefault;
      const base = form.querySelector('input[name="base"]')?.value?.trim() || '';
      try {
        const created = await api('/api/worktrees', {
          method: 'POST',
          body: JSON.stringify({
            agent: activeTerminalAgent() || state.currentSender || 'room',
            slug,
            base_branch: base || undefined,
            workspace_id: state.workspaceId,
          }),
        });
        const wt = created?.worktree || created;
        if (wt && ch && ch !== 'all') {
          await api(`/api/channels/${encodeURIComponent(ch)}/worktree`, {
            method: 'PUT',
            body: JSON.stringify({
              workspace_id: state.workspaceId,
              worktree_id: wt.id || slug,
              worktree_path: wt.path || '',
              branch: wt.branch || '',
            }),
          });
          state.channelWorktrees[ch] = { worktree_id: wt.id || slug, worktree_path: wt.path || '', branch: wt.branch || '' };
        }
        await Promise.all([loadWorktrees(), loadGitStatus()]);
        renderChannels();
        showToast(`Bound #${channelLabel(ch)} to worktree ${wt?.branch || slug}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      }
    },
  });
}

// ---------- Inline Composer Kitchen Bar, Kitchen Inspector & Command Board ----------

let lastKitchenBarHtml = null;

function renderKitchenBarUI() {
  const wrap = $('kitchenBar');
  if (!wrap) return;
  if (state.view !== 'chat') {
    wrap.classList.add('hidden');
    return;
  }
  const snap = runnerSnapshot();
  if (!snap.enabled) {
    wrap.classList.add('hidden');
    return;
  }
  if (!snap.agents.length) {
    if (state.uiMode === 'simple') {
      wrap.classList.add('hidden');
      lastKitchenBarHtml = '';
      return;
    }
    try {
      if (localStorage.getItem('ahub_kitchen_discovery_dismissed') === '1') {
        wrap.classList.add('hidden');
        lastKitchenBarHtml = '';
        return;
      }
    } catch {
      /* ignore */
    }
  }
  const chef = resolveActiveChef($('msgInput').value, {
    selectedChefId: state.selectedChefId,
    managedAgents: snap.agents,
  });
  const liveRun = chef ? snap.live.find((r) => r.agent === chef.config.id) || null : null;
  const ch = composerChannel();
  const lastCtxMsg = [...state.messages].reverse().find((m) => m.sender === chef?.config?.id && (m.meta?.usage_live?.pct != null || (m.meta?.context_window > 0 && m.meta?.context_used > 0)));
  const contextPct =
    liveRun?.usage_live?.pct ??
    lastCtxMsg?.meta?.usage_live?.pct ??
    (lastCtxMsg?.meta?.context_window > 0 ? Math.round((lastCtxMsg.meta.context_used / lastCtxMsg.meta.context_window) * 100) : null);

  const html = renderKitchenBar({
    chef,
    managedAgents: snap.agents,
    providerInfo: snap.info,
    liveRun,
    runnersEnabled: snap.enabled,
    usage: state.usageData,
    uiMode: state.uiMode,
    gitStatus: state.gitStatus,
    channelWorktree: state.channelWorktrees[ch] || null,
    worktrees: state.worktrees,
    planMode: Boolean(state.planModeByChannel[ch]),
    contextPct,
  });
  if (!html) {
    wrap.classList.add('hidden');
    lastKitchenBarHtml = '';
    return;
  }
  wrap.classList.remove('hidden');
  if (html !== lastKitchenBarHtml && !wrap.contains(document.activeElement)) {
    const expandedFor = wrap.querySelector('.kitchen-options[open]')?.closest('[data-active-chef]')?.dataset.activeChef;
    wrap.innerHTML = html;
    const options = wrap.querySelector('.kitchen-options');
    if (options && expandedFor && expandedFor === chef?.config.id) options.open = true;
    lastKitchenBarHtml = html;
  }
}

function renderKitchenInspectorUI() {
  if (!state.inspectedAgentId) return;
  const agent = state.agents.find((a) => a.id === state.inspectedAgentId);
  if (!agent) {
    closeKitchenInspector();
    return;
  }
  const snap = runnerSnapshot();
  const managed = snap.agents.find((a) => a.config.id === agent.id) || null;
  const liveRun = snap.live.find((r) => r.agent === agent.id) || null;
  const recentMessages = (state.boardMessages.length ? state.boardMessages : state.messages).filter((m) => m.sender === agent.id);
  const claims = state.boardClaims.length ? state.boardClaims : state.claims;
  $('kitchenTitle').textContent = `${agent.display_name || agent.id}`;
  $('kitchenSub').textContent = managed ? `@${agent.id} · Managed native harness` : `@${agent.id} · ${agent.client || 'External MCP'}`;
  $('kitchenBody').innerHTML = renderKitchenInspector({
    agent,
    managed,
    providerInfo: snap.info,
    claims,
    runs: state.inspectedData.runs || [],
    liveRun,
    memory: state.inspectedData.memory || [],
    recentMessages,
    defaultHuman: state.publicConfig.defaultHuman || 'human',
    currentChannel: state.channel,
    selectedDiffRunId: state.inspectedData.diffRunId || null,
    selectedDiff: state.inspectedData.diff || null,
    selectedOutputRunId: state.inspectedData.outputRunId || null,
    selectedOutput: state.inspectedData.output || null,
    usage: state.inspectedData.usage || state.boardUsage || null,
    rules: state.inspectedData.rules || [],
  });
}

async function removeExternalAgent(agentId, channel = null) {
  const ch = channel && channel !== 'all' ? channel : null;
  const qs = ch ? `?channel=${encodeURIComponent(ch)}` : '';
  const res = await api(`/api/agents/${encodeURIComponent(agentId)}${qs}`, { method: 'DELETE' });
  if (Array.isArray(res.agents)) state.agents = res.agents;
  renderRoster();
  populateAgentControls();
  renderKitchenInspectorUI();
  if ($('settingsDialog')?.open) renderSettingsModal();
  const revNote = res.revoked_tokens ? ` (${res.revoked_tokens} token${res.revoked_tokens === 1 ? '' : 's'} revoked)` : '';
  showToast(res.mode === 'channel' ? `Removed @${agentId} from #${res.channel}` : `Removed @${agentId} from Hub${revNote}`, 'info', 3200);
}

async function restoreExternalAgent(agentId, channel = null) {
  const ch = channel && channel !== 'all' ? channel : null;
  const res = await api(`/api/agents/${encodeURIComponent(agentId)}/restore`, {
    method: 'POST',
    body: JSON.stringify(ch ? { channel: ch } : {}),
  });
  if (Array.isArray(res.agents)) state.agents = res.agents;
  renderRoster();
  populateAgentControls();
  renderKitchenInspectorUI();
  if ($('settingsDialog')?.open) renderSettingsModal();
  showToast(ch ? `Restored @${agentId} in #${ch}` : `Restored @${agentId} to Hub`, 'success', 2800);
}

async function openKitchenInspector(agentId) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) {
    showToast(`Agent @${agentId} not found`, 'error');
    return;
  }
  state.inspectedAgentId = agentId;
  closeThread();
  if (state.diffOpen) closeDiffDrawer();
  state.inspectedData = { runs: [], memory: [] };
  $('rosterMode').classList.add('hidden');
  $('threadMode').classList.add('hidden');
  $('diffMode')?.classList.add('hidden');
  $('kitchenMode').classList.remove('hidden');
  renderKitchenInspectorUI();
  if (window.innerWidth <= 1120) openRightDrawer();

  const snap = runnerSnapshot();
  const isManaged = snap.agents.some((a) => a.config.id === agentId);
  const tasks = [api(`/api/claims?status=all&workspace_id=${encodeURIComponent(state.workspaceId)}`).then((d) => { state.boardClaims = d.claims || []; }).catch(() => {})];
  if (isManaged) {
    tasks.push(
      api(`/api/runner/runs?agent=${encodeURIComponent(agentId)}&limit=15`)
        .then((d) => { if (state.inspectedAgentId === agentId) state.inspectedData.runs = d.runs || []; })
        .catch(() => {}),
      api(`/api/runner/agents/${encodeURIComponent(agentId)}/memory`)
        .then((d) => { if (state.inspectedAgentId === agentId) state.inspectedData.memory = d.memory || []; })
        .catch(() => {}),
      api('/api/runner/usage?days=7')
        .then((d) => { if (state.inspectedAgentId === agentId) state.inspectedData.usage = d; })
        .catch(() => {}),
      api(`/api/runner/rules?agent=${encodeURIComponent(agentId)}`)
        .then((d) => { if (state.inspectedAgentId === agentId) state.inspectedData.rules = d.rules || []; })
        .catch(() => {}),
    );
  }
  await Promise.all(tasks);
  if (state.inspectedAgentId === agentId) renderKitchenInspectorUI();
}

function closeKitchenInspector() {
  state.inspectedAgentId = null;
  state.inspectedData = { runs: [], memory: [] };
  $('kitchenMode').classList.add('hidden');
  if (!state.threadData) $('rosterMode').classList.remove('hidden');
}

function updateBoardBadge() {
  const snap = runnerSnapshot();
  const count = snap.approvals.length + snap.recovery.length;
  for (const id of ['boardBadge', 'mobileBoardBadge']) {
    const badge = $(id);
    if (!badge) continue;
    badge.textContent = String(count);
    badge.classList.toggle('hidden', count === 0);
  }
  updateDocumentTitle();
}

function renderBoard() {
  updateBoardBadge();
  if (state.view !== 'board') return;
  const snap = runnerSnapshot();
  const model = buildBoardModel({
    agents: state.agents,
    managed: managedAgentStates(),
    liveRuns: snap.live,
    approvals: snap.approvals,
    recovery: snap.recovery,
    claims: state.boardClaims.length ? state.boardClaims : state.claims,
    messages: state.boardMessages.length ? state.boardMessages : state.messages,
    findings: state.boardFindings.length ? state.boardFindings : state.findings,
    defaultHuman: state.publicConfig.defaultHuman || 'human',
  });
  $('viewBoard').innerHTML = renderBoardView(model, {
    defaultHuman: state.publicConfig.defaultHuman || 'human',
    runnersEnabled: snap.enabled,
    paused: snap.paused,
    usage: state.boardUsage || null,
    system: state.boardSystem || null,
    jobs: state.boardJobs || null,
    showJobForm: Boolean(state.boardJobFormOpen),
    selectedJobId: state.boardJobLogsId || null,
    selectedJobLogs: state.boardJobLogs || null,
  });
}

async function loadBoardData() {
  try {
    const snap = runnerSnapshot();
    const wsQs = encodeURIComponent(state.workspaceId || 'default');
    const [claimsRes, msgsRes, findingsRes, usageRes, sysRes, jobsRes] = await Promise.all([
      api(`/api/claims?status=all&workspace_id=${wsQs}`),
      api(`/api/messages?limit=60&mark_read=false&workspace_id=${wsQs}`),
      api(`/api/findings?limit=20&workspace_id=${wsQs}`),
      snap.enabled ? api('/api/runner/usage?days=7').catch(() => null) : Promise.resolve(null),
      snap.enabled ? api('/api/runner/system').catch(() => null) : Promise.resolve(null),
      snap.enabled ? api('/api/runner/jobs').catch(() => null) : Promise.resolve(null),
    ]);
    state.boardClaims = claimsRes.claims || [];
    state.boardMessages = msgsRes.messages || [];
    state.boardFindings = findingsRes.findings || [];
    if (usageRes) state.boardUsage = usageRes;
    if (sysRes) state.boardSystem = sysRes;
    if (jobsRes) state.boardJobs = jobsRes.jobs || [];
  } catch {
    /* keep existing snapshot */
  }
  renderBoard();
}

let threadLibrary;

function renderThreadDrawer() {
  if (!state.threadData) return;
  threadLibrary?.syncSaveButton();
  const { root, replies } = state.threadData;
  const rs = messageRenderState();
  $('threadTitle').textContent = `Thread #${root.seq}`;
  $('threadHandoffBtn').classList.toggle('hidden', isTeammateSession() || Boolean(root.deleted_at));
  $('threadSub').textContent = `#${root.channel} · ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`;
  $('threadReplyAs').textContent = `Replying as @${state.currentSender}`;
  const compareTargets = getCompareTargets(root);
  const blindRound = getBlindRound(root);
  const isCompare = compareTargets.length >= 2;
  if (isCompare && state.threadCompareMode !== 'linear') {
    const toolbarLabel = blindRound
      ? blindRound.status === 'revealed'
        ? `Blind compare · ${compareTargets.length} independent answers`
        : `Blind compare · ${compareTargets.length} models (sealed)`
      : `Comparing ${compareTargets.length} agents side by side`;
    const canReview = reviewAnswers(state.threadData).length >= 2;
    const toolbar = `<div class="compare-toolbar">
      <span class="mono-meta">${escHtml(toolbarLabel)}</span>
      ${canReview ? '<button type="button" class="btn-secondary btn-xs" data-review-answers>Compare without names</button>' : ''}
      <button type="button" class="btn-secondary btn-xs" data-compare-mode="linear">Linear thread</button>
    </div>`;
    $('threadMessages').innerHTML =
      renderMessageHtml(root, rs, { inThread: true }) + toolbar + renderCompareDeck(root, replies, rs);
  } else {
    const toolbar = isCompare
      ? `<div class="compare-toolbar">
          <span class="mono-meta">Linear thread view</span>
          <button type="button" class="btn-secondary btn-xs" data-compare-mode="grid">Side-by-side compare</button>
        </div>`
      : '';
    const items = [root, ...replies];
    $('threadMessages').innerHTML =
      renderMessageHtml(items[0], rs, { inThread: true }) +
      toolbar +
      items.slice(1).map((m) => renderMessageHtml(m, rs, { inThread: true })).join('');
  }
  if (state.speakingSeq != null) syncReadAloudUI();
  if (!isCompare || state.threadCompareMode === 'linear') {
    $('threadMessages').scrollTop = $('threadMessages').scrollHeight;
  }
}

function applyBlindRoundUpdate(payload, { revealed = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  const prompt = payload.prompt && Number(payload.prompt.seq) > 0 ? payload.prompt : null;
  const replyList = Array.isArray(payload.replies)
    ? payload.replies.filter((r) => r && Number(r.seq) > 0)
    : payload.reply && Number(payload.reply.seq) > 0
      ? [payload.reply]
      : [];
  const rawRound = payload.round || prompt?.meta?.blind_round || null;
  const roundId = String(rawRound?.id || payload.round_id || payload.id || '').trim();
  const isRevealed = Boolean(
    revealed ||
      payload.revealed ||
      String(rawRound?.status || '').toLowerCase() === 'revealed' ||
      String(prompt?.meta?.blind_round?.status || '').toLowerCase() === 'revealed',
  );

  const feedMerged = mergeBlindRoundIntoMessages(state.messages, payload, { revealed: isRevealed });
  let nextMessages = feedMerged.messages;
  let feedChanged = feedMerged.changed;
  const existingFeedSeqs = new Set(nextMessages.map((m) => Number(m.seq)));
  const candidates = [...(prompt ? [prompt] : []), ...replyList];
  for (const item of candidates) {
    const seqNum = Number(item.seq);
    if (!existingFeedSeqs.has(seqNum) && matchesCurrentFeedFilter(item)) {
      nextMessages = [...nextMessages, item];
      existingFeedSeqs.add(seqNum);
      feedChanged = true;
    }
  }
  if (feedChanged) {
    nextMessages.sort((a, b) => Number(a.seq) - Number(b.seq));
    state.messages = nextMessages;
    renderMessages({ stickToBottom: false });
  }

  const boardMerged = mergeBlindRoundIntoMessages(state.boardMessages, payload, { revealed: isRevealed });
  if (boardMerged.changed) {
    state.boardMessages = boardMerged.messages;
    if (state.view === 'board') renderBoard();
    if (state.view === 'radar') renderRadar();
  }

  const openRoot = state.threadData?.root || null;
  const matchesOpenThread = Boolean(
    openRoot &&
      ((prompt && Number(openRoot.seq) === Number(prompt.seq)) ||
        (roundId && openRoot.meta?.blind_round?.id === roundId)),
  );
  if (matchesOpenThread) {
    const mergedRoot = prompt
      ? prompt
      : rawRound
        ? {
            ...openRoot,
            meta: {
              ...openRoot.meta,
              blind_round: {
                ...openRoot.meta?.blind_round,
                ...rawRound,
                ...(isRevealed ? { status: 'revealed' } : {}),
              },
            },
          }
        : openRoot;
    const prevReplies = Array.isArray(state.threadData.replies) ? state.threadData.replies : [];
    const replyMap = new Map(prevReplies.map((r) => [Number(r.seq), r]));
    for (const r of replyList) replyMap.set(Number(r.seq), r);
    const nextReplies = [...replyMap.values()]
      .map((r) =>
        roundId && isRevealed && r?.meta?.blind_round_id === roundId && r?.meta?.blind_sealed === true
          ? { ...r, meta: { ...r.meta, blind_sealed: false } }
          : r,
      )
      .sort((a, b) => Number(a.seq) - Number(b.seq));
    state.threadData = { ...state.threadData, root: mergedRoot, replies: nextReplies };
    renderThreadDrawer();
    applyRightPanelWidth({ expand: isCompareThreadWide() });
    if (!prompt || !Array.isArray(payload.replies)) {
      openThread(state.threadSeq, { refresh: true });
    }
  }
}

async function revealBlindRound(roundId, triggerBtn = null) {
  const id = String(roundId || '').trim();
  if (!id) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    recentlyRevealedBlindIds.add(id);
    setTimeout(() => recentlyRevealedBlindIds.delete(id), 10000);
    const res = await api(`/api/blind/${encodeURIComponent(id)}/reveal`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    applyBlindRoundUpdate(res, { revealed: true });
    playCue('done');
    showToast('Blind round revealed — all answers are now visible', 'success', 3200);
  } catch (err) {
    recentlyRevealedBlindIds.delete(id);
    showToast(err.message || 'Could not reveal blind round', 'error');
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
  }
}

function prefillBlindCrosscheck(roundId, fallbackTargets = '') {
  const id = String(roundId || '').trim();
  let targets = [];
  const openRound = getBlindRound(state.threadData?.root);
  if (openRound && (!id || openRound.id === id)) {
    targets = openRound.targets;
  }
  if (!targets.length && id) {
    const promptMsg = state.messages.find((m) => m?.meta?.blind_round?.id === id);
    const found = getBlindRound(promptMsg);
    if (found) targets = found.targets;
  }
  if (!targets.length && fallbackTargets) {
    targets = String(fallbackTargets)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const text = buildBlindCrosscheckPrompt(targets);
  if (state.view !== 'chat') switchView('chat');
  if (window.innerWidth <= 1120) closeMobileDrawers();
  const box = $('msgInput');
  if (!box) return;
  box.value = text;
  syncComposerRows(box, 2, 8);
  persistCurrentDraft(composerChannel());
  updateNotifyBar();
  renderKitchenBarUI();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

// ---------------- Data Loading ----------------

async function loadPublicConfig() {
  try {
    const cfg = await api('/api/config/public');
    state.publicConfig = { ...state.publicConfig, ...cfg };
    if (Array.isArray(cfg.workspaces) && cfg.workspaces.length) {
      state.workspaces = cfg.workspaces;
    }
    if (cfg.uiHash && !state.uiHash) state.uiHash = cfg.uiHash;
    if (cfg.version) applyVersionBadge(cfg.version);
    renderWorkspaceBar();
    updateDocumentTitle();
    $('hubNameEl').textContent = cfg.hubName || 'Agent Hub Studio';
    const hasSavedMode = Boolean(window.localStorage.getItem(WORKSPACE_MODE_STORAGE_KEY));
    const resolvedMode = loadWorkspaceMode(window.localStorage, { preset: state.publicConfig.preset });
    applyWorkspaceMode(resolvedMode, { persist: !hasSavedMode, silent: true });
    $('bridgeFooterRow').classList.toggle('hidden', !cfg.bridgeEnabled);
    syncActorSession();
    populateAgentControls();
  } catch {
    // 401 handled globally
  }
}

function rememberRoomAuthors(messages) {
  const cutoff = Date.now() - 86400000;
  for (const m of messages) {
    const time = Date.parse(m.created_at);
    if (!(time >= cutoff)) continue;
    const authors = state.recentAuthors.get(m.channel) || new Map();
    authors.set(m.sender, Math.max(time, authors.get(m.sender) || 0));
    state.recentAuthors.set(m.channel, authors);
  }
}

async function loadOverview() {
  const data = await api('/api/overview?limit=15');
  rememberRoomAuthors(data.recent_messages || []);
  state.channels = data.channels || [];
  if (Array.isArray(data.workspaces) && data.workspaces.length) {
    state.workspaces = data.workspaces;
  }
  state.agents = data.agents || [];
  state.projects = data.projects || [];
  state.latestSeq = data.latest_seq || 0;
  state.totalMessages = data.total_messages ?? state.channels.reduce((s, c) => s + (c.message_count || 0), 0);

  if (!state.workspaces.some((w) => w.id === state.workspaceId && !w.archived)) {
    state.workspaceId = saveActiveWorkspace(window.localStorage, 'default');
  }
  if (state.channel !== 'all') {
    const curCh = state.channels.find((c) => c.name === state.channel);
    if (!curCh || (curCh.workspace_id || 'default') !== state.workspaceId) {
      state.channel = defaultChannelForWorkspace(state.workspaceId);
    }
  }

  const activeClaimCount = (data.active_claims || []).filter((c) => (c.workspace_id || 'default') === state.workspaceId).length;
  for (const id of ['claimsBadge', 'mobileClaimsBadge']) {
    const el = $(id);
    if (!el) continue;
    el.textContent = String(activeClaimCount);
    el.classList.toggle('hidden', activeClaimCount === 0);
  }

  if (data.bridge_enabled) {
    $('bridgeFooterRow').classList.remove('hidden');
    $('bridgeStat').textContent = `bus: ${data.bridge?.inbound || 0} in / ${data.bridge?.outbound || 0} out`;
  }

  await refreshChannels();
  renderWorkspaceBar();
  populateAgentControls();
  populateChannelAndProjectSelects();
  renderChannels();
  renderRoster();
  updateHeader();
}

async function loadMessages({ beforeSeq = null, appendOlder = false } = {}) {
  const qs = new URLSearchParams({ limit: '60', mark_read: 'false', workspace_id: state.workspaceId || 'default' });
  if (state.channel !== 'all') qs.set('channel', state.channel);
  if (state.kindFilter !== 'all') qs.set('kind', state.kindFilter);
  if (state.pinnedOnly) qs.set('pinned', 'true');
  if (state.mentionsOnly) qs.set('mentions_for', state.currentSender || state.publicConfig.defaultHuman || 'human');
  if (state.search.trim()) qs.set('query', state.search.trim());
  if (beforeSeq != null) qs.set('before_seq', String(beforeSeq));

  const data = await api(`/api/messages?${qs.toString()}`);
  rememberRoomAuthors(data.messages || []);
  state.latestSeq = Math.max(state.latestSeq, data.latest_seq || 0);
  state.hasMoreMessages = Boolean(data.has_more);

  if (appendOlder) {
    const pane = $('viewChat');
    const prevHeight = pane.scrollHeight;
    const existingSeqs = new Set(state.messages.map((m) => m.seq));
    const older = (data.messages || []).filter((m) => !existingSeqs.has(m.seq));
    state.messages = [...older, ...state.messages];
    renderMessages({ stickToBottom: false });
    pane.scrollTop = pane.scrollHeight - prevHeight;
  } else {
    state.messages = data.messages || [];
    const actor = state.currentSender || state.publicConfig.defaultHuman || 'human';
    const isUnfilteredChannel =
      state.channel !== 'all' &&
      !state.search.trim() &&
      !state.pinnedOnly &&
      !state.mentionsOnly &&
      state.kindFilter === 'all';
    if (isUnfilteredChannel) {
      const prevRead = getLastRead(state.lastReadByChannel, state.channel, state.workspaceId);
      state.unreadDividerSeq = findFirstUnreadSeq(state.messages, prevRead, actor);
      const maxChannelSeq = state.messages.length ? Number(state.messages[state.messages.length - 1].seq) : 0;
      if (maxChannelSeq > 0) {
        state.lastReadByChannel = saveLastRead(window.localStorage, state.channel, maxChannelSeq, state.workspaceId);
      }
    } else {
      state.unreadDividerSeq = null;
    }
    if (state.channel === 'all') {
      for (const c of workspaceChannels()) delete state.unreadByChannel[c.name];
    } else {
      delete state.unreadByChannel[state.channel];
    }
    renderChannels();
    renderMessages({ stickToBottom: true });
  }
  updateHeader();
}

async function loadClaims() {
  const wsId = state.workspaceId || 'default';
  const qs = new URLSearchParams({ status: $('claimStatusFilter').value, workspace_id: wsId });
  const proj = $('claimProjectFilter').value;
  if (proj && proj !== 'all') qs.set('project', proj);
  const readyQs = new URLSearchParams({ workspace_id: wsId });
  if (proj && proj !== 'all') readyQs.set('project', proj);

  const [data, readyRes] = await Promise.all([
    api(`/api/claims?${qs.toString()}`),
    api(`/api/claims/ready?${readyQs.toString()}`).catch(() => null),
  ]);
  const readyList = Array.isArray(readyRes?.claims)
    ? readyRes.claims
    : Array.isArray(readyRes?.ready)
      ? readyRes.ready
      : [];
  state.readyClaimKeys = new Set(
    readyList.map((item) => (typeof item === 'string' ? item : item?.scope_key)).filter(Boolean),
  );

  let rows = data.claims || [];
  if (state.search.trim()) {
    const q = state.search.trim().toLowerCase();
    rows = rows.filter(
      (c) =>
        (c.target || '').toLowerCase().includes(q) ||
        (c.scope_key || '').toLowerCase().includes(q) ||
        (c.summary || '').toLowerCase().includes(q) ||
        (c.owner || '').toLowerCase().includes(q),
    );
  }
  state.claims = rows;
  renderClaims();
}

async function loadLedgerMemory() {
  const qs = new URLSearchParams();
  if (state.search.trim()) qs.set('query', state.search.trim());
  try {
    const res = await api(`/api/memory?${qs.toString()}`);
    state.ledgerMemory = Array.isArray(res?.memory) ? res.memory : [];
  } catch {
    state.ledgerMemory = [];
  }
  renderFindings();
}

async function loadLedgerHandoffs() {
  const wsQs = encodeURIComponent(state.workspaceId || 'default');
  try {
    const res = await api(`/api/messages?limit=80&mark_read=false&workspace_id=${wsQs}`);
    const q = state.search.trim().toLowerCase();
    state.ledgerHandoffs = (res?.messages || [])
      .filter((m) => m && !m.deleted_at && ['handoff', 'proposal', 'decision'].includes(String(m.kind || '').toLowerCase()))
      .filter((m) => {
        if (!q) return true;
        return `${m.subject || ''} ${m.body || ''} ${m.sender || ''}`.toLowerCase().includes(q);
      })
      .reverse();
  } catch {
    state.ledgerHandoffs = [];
  }
  renderFindings();
}

async function loadLedgerSecrets() {
  try {
    const res = await api('/api/secrets');
    state.ledgerSecrets = Array.isArray(res?.secrets) ? res.secrets : [];
  } catch {
    state.ledgerSecrets = [];
  }
  renderFindings();
}

async function loadFindings() {
  const qs = new URLSearchParams({ workspace_id: state.workspaceId || 'default' });
  const proj = $('findingProjectFilter').value;
  const kind = $('findingKindFilter').value;
  const status = $('findingStatusFilter').value;
  const sev = $('findingSeverityFilter').value;
  if (proj && proj !== 'all') qs.set('project', proj);
  if (kind && kind !== 'all') qs.set('kind', kind);
  if (status && status !== 'all') qs.set('status', status);
  if (sev && sev !== 'all') qs.set('severity', sev);
  if (state.search.trim()) qs.set('query', state.search.trim());

  const [data] = await Promise.all([
    api(`/api/findings?${qs.toString()}`),
    state.ledgerTab === 'memory'
      ? api(`/api/memory${state.search.trim() ? `?query=${encodeURIComponent(state.search.trim())}` : ''}`)
          .then((r) => { state.ledgerMemory = Array.isArray(r?.memory) ? r.memory : []; })
          .catch(() => {})
      : state.ledgerMemory.length === 0
        ? api('/api/memory').then((r) => { state.ledgerMemory = Array.isArray(r?.memory) ? r.memory : []; }).catch(() => {})
        : Promise.resolve(),
    state.ledgerTab === 'handoffs' || state.ledgerHandoffs.length === 0
      ? api(`/api/messages?limit=80&mark_read=false&workspace_id=${encodeURIComponent(state.workspaceId || 'default')}`)
          .then((r) => {
            const q = state.search.trim().toLowerCase();
            state.ledgerHandoffs = (r?.messages || [])
              .filter((m) => m && !m.deleted_at && ['handoff', 'proposal', 'decision'].includes(String(m.kind || '').toLowerCase()))
              .filter((m) => !q || `${m.subject || ''} ${m.body || ''} ${m.sender || ''}`.toLowerCase().includes(q))
              .reverse();
          })
          .catch(() => {})
      : Promise.resolve(),
    !isTeammateSession() && (state.ledgerTab === 'secrets' || state.ledgerSecrets.length === 0)
      ? api('/api/secrets')
          .then((r) => { state.ledgerSecrets = Array.isArray(r?.secrets) ? r.secrets : []; })
          .catch(() => {})
      : Promise.resolve(),
  ]);
  state.findings = data.findings || [];
  if (data.projects) {
    state.projects = data.projects;
    populateChannelAndProjectSelects();
  }
  renderFindings();
}

// A root sequence is unique across workspaces in this room. Keep unsent replies in this tab only.
const threadDrafts = new Map();
let threadRequest = 0;
let requestedThread = null;

function selectThreadDraft(nextSeq) {
  if (state.threadSeq === nextSeq) return;
  const input = $('threadReplyInput');
  if (state.threadSeq != null && input.value) threadDrafts.set(state.threadSeq, input.value);
  input.value = threadDrafts.get(nextSeq) || '';
  threadDrafts.delete(nextSeq);
  syncComposerRows(input, 2, 6);
  clearScreenshot('thread');
  state.threadSeq = nextSeq;
}

async function openThread(seq, { refresh = false } = {}) {
  if (refresh && requestedThread !== seq) return;
  requestedThread = seq;
  const request = ++threadRequest;
  try {
    const data = await api(`/api/messages/${seq}/thread`);
    if (request !== threadRequest) return;
    requestedThread = data.root.seq;
    selectThreadDraft(data.root.seq);
    if (state.threadData?.root?.seq !== data.root.seq) $('threadMessages').scrollTop = 0;
    state.threadData = data;
    state.inspectedAgentId = null;
    if (state.diffOpen) closeDiffDrawer();
    $('rosterMode').classList.add('hidden');
    $('kitchenMode').classList.add('hidden');
    $('diffMode')?.classList.add('hidden');
    $('threadMode').classList.remove('hidden');
    renderThreadDrawer();
    applyRightPanelWidth({ expand: isCompareThreadWide() });
    if (window.innerWidth <= 1120) openRightDrawer();
  } catch (err) {
    if (request !== threadRequest) return;
    requestedThread = state.threadSeq;
    showToast(err.message, 'error');
  }
}

function closeThread() {
  ++threadRequest;
  requestedThread = null;
  selectThreadDraft(null);
  state.threadData = null;
  $('threadMode').classList.add('hidden');
  if (!state.inspectedAgentId && !state.diffOpen) $('rosterMode').classList.remove('hidden');
  applyRightPanelWidth();
}

function jumpToMessage(seq) {
  const el = $('messageList').querySelector(`[data-seq="${seq}"]`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('highlight-flash');
    setTimeout(() => el.classList.remove('highlight-flash'), 1600);
  } else {
    openThread(seq);
  }
}

// ---------------- View Navigation ----------------

function switchView(view) {
  if (state.view === 'findings' && view !== 'findings') clearRevealedSecrets();
  if (state.view === 'chat' && view !== 'chat' && state.voice.active) stopVoiceDictation();
  if (state.view === 'chat' && view !== 'chat' && state.findInThread.open) closeFindInThread();
  state.view = view;
  document.querySelectorAll('.view-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  $('chatStageGrid')?.classList.toggle('hidden', view !== 'chat');
  $('viewChat').classList.toggle('hidden', view !== 'chat');
  $('composerWrap').classList.toggle('hidden', view !== 'chat');
  $('viewBoard').classList.toggle('hidden', view !== 'board');
  $('viewRadar')?.classList.toggle('hidden', view !== 'radar');
  $('viewAutomations')?.classList.toggle('hidden', view !== 'automations');
  renderLiveRuns();
  renderKitchenBarUI();
  renderPromptQueueUI();
  renderTerminalDrawerUI();
  renderSplitPane();
  $('viewClaims').classList.toggle('hidden', view !== 'claims');
  $('viewFindings').classList.toggle('hidden', view !== 'findings');
  $('jumpBottomBtn').classList.add('hidden');
  renderChannels();
  updateHeader();
  renderAttention();
  if (view === 'chat') renderPlaybookStrip();
  if (view === 'board') loadBoardData();
  if (view === 'radar') loadRadarData();
  if (view === 'automations') loadAutomationsData();
  if (view === 'claims') {
    if (state.claimsViewMode === 'worktrees') loadWorktrees();
    else loadClaims();
  }
  if (view === 'findings') loadFindings();
  closeMobileDrawers();
}

// ---------------- Realtime SSE with Last-Event-ID Replay ----------------

function matchesCurrentFeedFilter(msg) {
  const msgCh = state.channels.find((c) => c.name === msg.channel);
  const msgWs = msgCh ? msgCh.workspace_id || 'default' : (msg.channel.includes('__') ? msg.channel.split('__')[0] : 'default');
  if (msgWs !== (state.workspaceId || 'default')) return false;
  if (state.channel !== 'all' && msg.channel !== state.channel) return false;
  if (state.kindFilter !== 'all' && msg.kind !== state.kindFilter) return false;
  if (state.pinnedOnly && !msg.pinned) return false;
  if (state.mentionsOnly && !messageMentionsActor(msg, state.currentSender || state.publicConfig.defaultHuman || 'human')) {
    return false;
  }
  if (state.search.trim()) {
    const q = state.search.trim().toLowerCase();
    return (
      (msg.body || '').toLowerCase().includes(q) ||
      (msg.subject || '').toLowerCase().includes(q) ||
      (msg.sender || '').toLowerCase().includes(q)
    );
  }
  return true;
}

// Coalesce high-frequency SSE presence/reachability/runner/terminal bursts into 1 paint per animation frame
const ssePaintDirty = {
  rafId: 0,
  agentControls: false,
  roster: false,
  channels: false,
  kitchenBar: false,
  promptQueue: false,
  board: false,
  radar: false,
  kitchenInspector: false,
  docTitle: false,
  wakeBarsAll: false,
  wakeBarSeqs: new Set(),
  termOutput: false,
  inspector: false,
};

function flushSseBurstPaint() {
  ssePaintDirty.rafId = 0;
  const doAgentControls = ssePaintDirty.agentControls;
  const doRoster = ssePaintDirty.roster;
  const doChannels = ssePaintDirty.channels;
  const doKitchenBar = ssePaintDirty.kitchenBar;
  const doPromptQueue = ssePaintDirty.promptQueue;
  const doBoard = ssePaintDirty.board;
  const doRadar = ssePaintDirty.radar;
  const doKitchenInspector = ssePaintDirty.kitchenInspector;
  const doDocTitle = ssePaintDirty.docTitle;
  const doWakeBarsAll = ssePaintDirty.wakeBarsAll;
  const wakeSeqs = ssePaintDirty.wakeBarSeqs.size ? [...ssePaintDirty.wakeBarSeqs] : null;
  const doTermOutput = ssePaintDirty.termOutput;
  const doInspector = ssePaintDirty.inspector;

  ssePaintDirty.agentControls = false;
  ssePaintDirty.roster = false;
  ssePaintDirty.channels = false;
  ssePaintDirty.kitchenBar = false;
  ssePaintDirty.promptQueue = false;
  ssePaintDirty.board = false;
  ssePaintDirty.radar = false;
  ssePaintDirty.kitchenInspector = false;
  ssePaintDirty.docTitle = false;
  ssePaintDirty.wakeBarsAll = false;
  ssePaintDirty.wakeBarSeqs.clear();
  ssePaintDirty.termOutput = false;
  ssePaintDirty.inspector = false;

  if (doAgentControls) populateAgentControls();
  if (doRoster) renderRoster();
  if (doChannels) renderChannels();
  if (doKitchenBar) {
    lastKitchenBarHtml = null;
    renderKitchenBarUI();
  }
  if (doPromptQueue) renderPromptQueueUI();
  if (doBoard) renderBoard();
  if (doRadar) renderRadar();
  if (doKitchenInspector) renderKitchenInspectorUI();
  if (doDocTitle && !doChannels) updateDocumentTitle();
  if (doWakeBarsAll) {
    syncVisibleMessageWakeBars();
  } else if (wakeSeqs) {
    for (const seq of wakeSeqs) syncMessageWakeBar(seq);
  }
  if (doTermOutput && (state.terminalOpen || state.splitMode === 'terminal') && state.terminalActiveRunId) {
    const activeRun = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId);
    if (activeRun) {
      const rendered = renderAnsiChunks(activeRun.chunks || []);
      document.querySelectorAll('[data-term-output]').forEach((out) => {
        out.innerHTML = rendered;
        out.scrollTop = out.scrollHeight;
      });
    }
  }
  if (doInspector) {
    syncInspectorPill();
    if ($('inspectorDialog')?.open) renderInspector();
  }
}

function scheduleSseBurstPaint(flags = {}) {
  if (flags.agentControls) ssePaintDirty.agentControls = true;
  if (flags.roster) ssePaintDirty.roster = true;
  if (flags.channels) ssePaintDirty.channels = true;
  if (flags.kitchenBar) ssePaintDirty.kitchenBar = true;
  if (flags.promptQueue) ssePaintDirty.promptQueue = true;
  if (flags.board) ssePaintDirty.board = true;
  if (flags.radar) ssePaintDirty.radar = true;
  if (flags.kitchenInspector) ssePaintDirty.kitchenInspector = true;
  if (flags.docTitle) ssePaintDirty.docTitle = true;
  if (flags.wakeBarsAll) ssePaintDirty.wakeBarsAll = true;
  if (flags.wakeBarSeq) ssePaintDirty.wakeBarSeqs.add(Number(flags.wakeBarSeq));
  if (flags.termOutput) ssePaintDirty.termOutput = true;
  if (flags.inspector) ssePaintDirty.inspector = true;
  if (!ssePaintDirty.rafId) {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
    ssePaintDirty.rafId = raf(flushSseBurstPaint);
  }
}

function flushSseBurstPaintNow() {
  if (!ssePaintDirty.rafId) return;
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(ssePaintDirty.rafId);
  else clearTimeout(ssePaintDirty.rafId);
  flushSseBurstPaint();
}

function connectSSE() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  clearTimeout(state.reconnectTimer);
  setConnectionState('connecting', 'Syncing stream…');

  const url = state.latestSeq > 0 ? `/events?since_seq=${state.latestSeq}` : '/events';
  const es = new EventSource(url);
  state.es = es;
  attachRunnerSSE(es);

  es.addEventListener('ready', (ev) => {
    const wasDropped = Boolean(state.sseHadDrop);
    state.sseHadDrop = false;
    clearTimeout(state.offlineGraceTimer);
    state.offlineGraceTimer = null;
    $('reconnectBanner')?.classList.add('hidden');
    state.reconnectDelay = 1200;
    setConnectionState('live', 'Connected');
    try {
      const d = JSON.parse(ev.data);
      if (d.latest_seq) {
        state.latestSeq = Math.max(state.latestSeq, d.latest_seq);
        syncLatestSeqDisplays();
      }
      if (d.ui_hash) {
        if (!state.uiHash) {
          state.uiHash = d.ui_hash;
        } else if (d.ui_hash !== state.uiHash) {
          const btn = $('updateAvailableBtn');
          const txt = $('updateAvailableText');
          if (txt) txt.textContent = d.version ? `Updated v${d.version} · Reload` : 'Update ready · Reload';
          if (btn) btn.classList.remove('hidden');
        }
      }
      if (d.version && !state.serverVersion) state.serverVersion = d.version;
    } catch {
      /* ignore */
    }
    if (wasDropped) {
      loadOverview().catch(() => {});
      loadMessages().catch(() => {});
      loadAttention().catch(() => {});
      loadNeedsYou().catch(() => {});
      loadReachability().catch(() => {});
    }
  });

  es.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    showStudio?.onMessage(msg);
    rememberRoomAuthors([msg]);
    const isNew = msg.seq > state.latestSeq;
    state.latestSeq = Math.max(state.latestSeq, msg.seq);
    syncLatestSeqDisplays();

    if (isNew) {
      state.totalMessages += 1;
      const ch = state.channels.find((c) => c.name === msg.channel);
      if (ch) {
        ch.message_count = (ch.message_count || 0) + 1;
      } else {
        loadOverview();
      }
      if (state.view !== 'chat' || (state.channel !== 'all' && state.channel !== msg.channel)) {
        state.unreadByChannel[msg.channel] = (state.unreadByChannel[msg.channel] || 0) + 1;
      }
      renderChannels();
    }

    // Update parent reply_count if present in feed
    if (msg.reply_to) {
      const parent = state.messages.find((m) => m.seq === msg.reply_to);
      if (parent) parent.reply_count = (parent.reply_count || 0) + 1;
      if (state.threadSeq && (msg.reply_to === state.threadSeq || msg.seq === state.threadSeq)) {
        openThread(state.threadSeq, { refresh: true });
      }
    }
    if (msg.meta?.blind_round_id) {
      const blindId = String(msg.meta.blind_round_id);
      const senderLow = String(msg.sender || '').trim().toLowerCase();
      const blindParent = state.messages.find((m) => m?.meta?.blind_round?.id === blindId);
      if (blindParent && senderLow) {
        const prevSub = Array.isArray(blindParent.meta.blind_round.submitted) ? blindParent.meta.blind_round.submitted : [];
        if (!prevSub.includes(senderLow)) {
          blindParent.meta = {
            ...blindParent.meta,
            blind_round: { ...blindParent.meta.blind_round, submitted: [...prevSub, senderLow] },
          };
        }
      }
      if (state.threadSeq && state.threadData?.root?.meta?.blind_round?.id === blindId) {
        openThread(state.threadSeq, { refresh: true });
      }
    }

    if (matchesCurrentFeedFilter(msg) && !state.messages.some((m) => m.seq === msg.seq)) {
      const pane = $('viewChat');
      const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
      state.messages.push(msg);
      renderMessages({ stickToBottom: nearBottom });
      if (nearBottom && state.channel !== 'all' && msg.channel === state.channel) {
        state.lastReadByChannel = saveLastRead(window.localStorage, state.channel, msg.seq, state.workspaceId);
      }
      if (!nearBottom) {
        state.unreadBelow += 1;
        $('jumpBottomText').textContent = `${state.unreadBelow} new ${state.unreadBelow === 1 ? 'message' : 'messages'}`;
        $('jumpBottomBtn').classList.remove('hidden');
        updateDocumentTitle();
      }
    } else if (state.view === 'chat' && (state.channel === 'all' || state.channel === msg.channel)) {
      renderRoomIndicators();
    }
    const msgChObj = state.channels.find((c) => c.name === msg.channel);
    const msgWsId = msgChObj ? msgChObj.workspace_id || 'default' : (msg.channel.includes('__') ? msg.channel.split('__')[0] : 'default');
    if (msgWsId === (state.workspaceId || 'default') && !state.boardMessages.some((m) => m.seq === msg.seq)) {
      state.boardMessages.push(msg);
      if (state.boardMessages.length > 80) state.boardMessages.shift();
      if (state.view === 'board') renderBoard();
      if (state.view === 'radar') renderRadar();
    }
    if (isNew) {
      const actor = state.currentSender || state.publicConfig.defaultHuman || 'human';
      if (msg.sender !== actor) {
        if (msg.kind === 'proposal') {
          playCue('proposal');
          const key = `proposal:${msg.seq}`;
          if (!state.notifiedEventKeys.has(key)) {
            state.notifiedEventKeys.add(key);
            sendDesktopNotification('proposal', msg, () => jumpToMessageInChannel(msg.seq, msg.channel));
          }
        } else if (msg.kind === 'alert') {
          playCue('alert');
        } else if (msg.kind === 'handoff' || messageMentionsActor(msg, actor)) {
          playCue('mention');
        }
        if (messageMentionsActor(msg, actor)) {
          const key = `mention:${msg.seq}`;
          if (!state.notifiedEventKeys.has(key)) {
            state.notifiedEventKeys.add(key);
            sendDesktopNotification('owner_mention', msg, () => jumpToMessageInChannel(msg.seq, msg.channel));
          }
        }
      }
      if (msg.kind === 'proposal' || msg.ack_required || messageMentionsActor(msg, actor)) {
        loadAttention();
      }
    }
    if (state.inspectedAgentId && msg.sender === state.inspectedAgentId) renderKitchenInspectorUI();
    clearWakeStatusForAgent(msg.sender, msg.channel, Number(msg.seq) || Infinity);
    scheduleWakeNudges();
  });

  es.addEventListener('message_updated', (ev) => {
    const updated = JSON.parse(ev.data);
    const idx = state.messages.findIndex((m) => m.seq === updated.seq);
    if (idx !== -1) {
      state.messages[idx] = updated;
      renderMessages({ stickToBottom: false });
    }
    const bIdx = state.boardMessages.findIndex((m) => m.seq === updated.seq);
    if (bIdx !== -1) {
      state.boardMessages[bIdx] = updated;
      if (state.view === 'board') renderBoard();
      if (state.view === 'radar') renderRadar();
    }
    if (state.threadSeq && (updated.seq === state.threadSeq || updated.reply_to === state.threadSeq)) {
      openThread(state.threadSeq, { refresh: true });
    }
  });

  es.addEventListener('message_deleted', (ev) => {
    const deleted = JSON.parse(ev.data);
    const removedMsg = state.messages.find((m) => m.seq === deleted.seq) || state.boardMessages.find((m) => m.seq === deleted.seq) || null;
    const replyTo = deleted.reply_to || removedMsg?.reply_to || null;
    const chName = deleted.channel || removedMsg?.channel || null;
    if (replyTo) {
      const parent = state.messages.find((m) => m.seq === replyTo);
      if (parent && parent.reply_count > 0) parent.reply_count = Math.max(0, parent.reply_count - 1);
    }
    if (chName) {
      const ch = state.channels.find((c) => c.name === chName);
      if (ch && ch.message_count > 0) ch.message_count = Math.max(0, ch.message_count - 1);
    }
    state.messages = state.messages.filter((m) => m.seq !== deleted.seq);
    state.boardMessages = state.boardMessages.filter((m) => m.seq !== deleted.seq);
    state.deliveryBySeq.delete(Number(deleted.seq));
    state.totalMessages = Math.max(0, state.totalMessages - 1);
    renderMessages({ stickToBottom: false });
    renderChannels();
    if (state.view === 'board') renderBoard();
    if (state.view === 'radar') renderRadar();
    if (state.threadSeq === deleted.seq) closeThread();
    else if (state.threadSeq && replyTo === state.threadSeq) openThread(state.threadSeq, { refresh: true });
  });

  es.addEventListener('blind_round_updated', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      applyBlindRoundUpdate(data, { revealed: false });
      loadNeedsYou().catch(() => {});
    } catch {
      /* ignore malformed blind_round_updated SSE */
    }
  });

  es.addEventListener('blind_round_revealed', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      const roundId = String(data?.round?.id || data?.prompt?.meta?.blind_round?.id || data?.round_id || '').trim();
      const wasManual = Boolean(roundId && recentlyRevealedBlindIds.has(roundId));
      applyBlindRoundUpdate(data, { revealed: true });
      loadNeedsYou().catch(() => {});
      if (!wasManual) {
        playCue('done');
        const targetCount = Array.isArray(data?.round?.targets) ? data.round.targets.length : 0;
        showToast(
          targetCount ? `Blind round revealed — all ${targetCount} models submitted` : 'Blind round revealed',
          'success',
          3500,
        );
      }
    } catch {
      /* ignore malformed blind_round_revealed SSE */
    }
  });

  es.addEventListener('relay_pending', (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const r = d?.relay || d;
      playCue('proposal');
      if (r?.channel && r.channel !== state.channel) {
        showToast(`Relay pending in #${channelLabel(r.channel)}: @${r.from_agent || 'agent'} -> @${r.target_agent || 'agent'}`, 'info', 3200);
      }
    } catch {
      /* ignore malformed relay_pending */
    }
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('relay_resolved', (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const rid = d?.relay?.id ?? d?.id;
      if (rid != null) state.relayDrafts.delete(String(rid));
    } catch {
      /* ignore malformed relay_resolved */
    }
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('hop_ceiling', (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const who = d?.target || d?.agent || d?.from;
      playCue('alert');
      if (who) {
        showToast(`@${who} paused at hop ceiling — open Needs You to resume`, 'info', 3600);
      }
    } catch {
      /* ignore malformed hop_ceiling */
    }
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('channel_updated', (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const chObj = d?.channel && typeof d.channel === 'object' ? d.channel : d;
      const chName = typeof d?.channel === 'string' ? d.channel : chObj?.name;
      if (chName) {
        const existing = state.channels.find((c) => c.name === chName);
        if (existing) {
          if (d?.relay_mode) existing.relay_mode = d.relay_mode;
          if (chObj && typeof chObj === 'object') Object.assign(existing, chObj);
        }
        renderChannels();
        updateHeader();
      }
    } catch {
      /* ignore malformed channel_updated */
    }
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('agents_updated', (ev) => {
    const d = JSON.parse(ev.data);
    if (d.agents) {
      state.agents = d.agents;
      scheduleSseBurstPaint({
        agentControls: true,
        roster: true,
        board: true,
        radar: true,
        kitchenInspector: true,
      });
    }
  });

  es.addEventListener('channel_renamed', (ev) => {
    const d = JSON.parse(ev.data);
    syncPinnedChannelRename(d.from, d.to);
    if ($('memoryDialog').open && memoryRoom === d.from) {
      setMemoryRoom(d.to);
      loadMemoryList();
    }
    if (state.recentAuthors.has(d.from)) {
      state.recentAuthors.set(d.to, state.recentAuthors.get(d.from));
      state.recentAuthors.delete(d.from);
    }
    if (state.channel === d.from) {
      state.channel = d.to;
      loadMessages();
    }
  });
  es.addEventListener('channel_deleted', (ev) => {
    const d = JSON.parse(ev.data);
    syncPinnedChannelDelete(d.name);
    if ($('memoryDialog').open && memoryRoom === d.name) {
      setMemoryRoom(null);
      loadMemoryList();
    }
    state.recentAuthors.delete(d.name);
    renderRoomIndicators();
    if (state.channel === d.name) {
      state.channel = defaultChannelForWorkspace();
      loadMessages();
      // The owner who deleted it gets their own toast from the dialog.
      if (!(chDlg.mode === 'delete' && chDlg.name === d.name)) showToast(`#${channelLabel(d.name)} was deleted`, 'info');
    }
  });

  es.addEventListener('workspaces_updated', (ev) => {
    const d = JSON.parse(ev.data);
    if (Array.isArray(d.workspaces) && d.workspaces.length) {
      state.workspaces = d.workspaces;
      const stillValid = state.workspaces.some((w) => w.id === state.workspaceId && !w.archived);
      if (!stillValid) {
        selectWorkspace('default');
        return;
      }
      renderWorkspaceBar();
      renderChannels();
      updateHeader();
    }
  });

  es.addEventListener('settings_updated', (ev) => {
    try {
      const d = JSON.parse(ev.data);
      if (d?.effective) {
        state.publicConfig = { ...state.publicConfig, ...d.effective };
        $('hubNameEl').textContent = state.publicConfig.hubName || 'Agent Hub Studio';
        updateDocumentTitle();
      }
      if (d?.settings && state.settingsData) {
        state.settingsData.settings = d.settings;
        if (d.effective) state.settingsData.effective = d.effective;
        if ($('settingsDialog')?.open) renderSettingsModal();
      }
    } catch {
      /* ignore */
    }
  });

  es.addEventListener('providers_updated', () => {
    if ($('settingsDialog')?.open && state.settingsTab === 'tools') {
      loadSettingsData({ refreshProviders: true }).catch(() => {});
    }
  });

  es.addEventListener('setup_updated', () => {
    if ($('connectDialog')?.open) {
      loadSetupClients({ keepApplyResult: true }).catch(() => {});
      loadSetupHooks().catch(() => {});
    }
  });

  es.addEventListener('reachability_updated', (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const activeCh = composerChannel();
      if (d && Array.isArray(d.agents) && (!d.channel || d.channel === activeCh)) {
        state.reachability = d;
        state.reachabilityUnavailable = false;
        if (d.channel_roster && (!d.channel_roster.channel || d.channel_roster.channel === activeCh)) {
          const prev = state.channelRoster && state.channelRoster.channel === activeCh ? state.channelRoster : null;
          state.channelRoster = normalizeChannelRoster(
            {
              ...(prev || {}),
              ...d.channel_roster,
              effective_all: Array.isArray(d.channel_roster.effective_all)
                ? d.channel_roster.effective_all
                : prev?.effective_all || null,
              available: Array.isArray(d.channel_roster.available)
                ? d.channel_roster.available
                : prev?.available || null,
              offline_count: typeof d.channel_roster.offline_count === 'number'
                ? d.channel_roster.offline_count
                : prev?.offline_count ?? null,
            },
            activeCh,
          );
          state.channelRosterUnavailable = false;
        }
        scheduleSseBurstPaint({ roster: true, wakeBarsAll: true });
        return;
      }
    } catch {
      /* fall through to fresh fetch */
    }
    loadReachability().catch(() => {});
  });

  const handleChannelRosterSse = (ev) => {
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const activeCh = composerChannel();
      if (d && (!d.channel || d.channel === activeCh)) {
        const prev = state.channelRoster && state.channelRoster.channel === activeCh ? state.channelRoster : null;
        state.channelRoster = normalizeChannelRoster(
          {
            ...(prev || {}),
            ...d,
            effective_all: Array.isArray(d.effective_all) ? d.effective_all : null,
            available: Array.isArray(d.available) ? d.available : prev?.available || null,
            offline_count: typeof d.offline_count === 'number' ? d.offline_count : prev?.offline_count ?? null,
          },
          activeCh,
        );
        state.channelRosterUnavailable = false;
        scheduleSseBurstPaint({ roster: true, agentControls: true, wakeBarsAll: true });
        if (Array.isArray(d.effective_all) && Array.isArray(d.available)) return;
      }
    } catch {
      /* fall through to fresh fetch */
    }
    loadChannelMembers().catch(() => {});
  };
  es.addEventListener('channel_members_updated', handleChannelRosterSse);
  es.addEventListener('channel_roster_updated', handleChannelRosterSse);

  es.addEventListener('auto_wake_status', (ev) => {
    try {
      handleAutoWakeStatus(JSON.parse(ev.data), { deferPaint: true });
    } catch {
      /* ignore malformed wake event */
    }
  });

  es.addEventListener('mention_delivery', (ev) => {
    try {
      const d = JSON.parse(ev.data);
      const seq = Number(d?.seq || 0);
      if (!seq || !d?.delivery) return;
      state.deliveryBySeq.set(seq, d.delivery);
      if (state.deliveryBySeq.size > 100) {
        const oldest = state.deliveryBySeq.keys().next().value;
        state.deliveryBySeq.delete(oldest);
      }
      scheduleSseBurstPaint({ wakeBarSeq: seq });
    } catch {
      /* ignore malformed delivery event */
    }
  });

  es.addEventListener('channels_updated', (ev) => {
    const d = JSON.parse(ev.data);
    if (d.channels) {
      state.channels = d.channels;
      populateChannelAndProjectSelects();
      renderChannels();
      updateHeader();
    }
  });

  es.addEventListener('claims_updated', () => {
    loadOverview();
    if (state.view === 'claims') loadClaims();
    if (state.view === 'board') loadBoardData();
    if (state.view === 'radar') loadRadarData();
    if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId);
    loadAttention();
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('invites_updated', () => {
    if (isTeammateSession() || !$('settingsDialog')?.open) return;
    listInvites()
      .then((res) => {
        if (Array.isArray(res?.invites)) {
          state.settingsInvites = res.invites;
          renderSettingsModal();
        }
      })
      .catch(() => {});
  });

  es.addEventListener('mcp_trace', (ev) => {
    try {
      const trace = JSON.parse(ev.data);
      if (trace && typeof trace === 'object') {
        state.mcpTraces.push(trace);
        if (state.mcpTraces.length > 500) state.mcpTraces.splice(0, state.mcpTraces.length - 500);
        scheduleSseBurstPaint({ inspector: true });
      }
    } catch {
      /* ignore malformed trace */
    }
  });

  es.addEventListener('attention_updated', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (payload && typeof payload === 'object') {
        const prevProposals = Array.isArray(state.attention?.proposals) ? state.attention.proposals.length : 0;
        const nextProposals = Array.isArray(payload.proposals) ? payload.proposals.length : 0;
        state.attention = payload;
        renderAttention();
        if (nextProposals > prevProposals) playCue('proposal');
      } else {
        loadAttention();
      }
    } catch {
      loadAttention();
    }
  });

  es.addEventListener('proposal_decided', () => {
    loadAttention();
    if (state.view === 'radar') renderRadar();
  });

  es.addEventListener('findings_updated', () => {
    if (state.view === 'findings') loadFindings();
    if (state.view === 'board') loadBoardData();
  });

  es.addEventListener('job_updated', () => {
    if (state.view === 'board') loadBoardData();
  });

  es.addEventListener('usage_updated', () => {
    loadUsageData().catch(() => {});
    if ($('needsYouDrawer')?.open && !isTeammateSession()) {
      loadUsageWindows().catch(() => {});
    }
  });

  es.addEventListener('computer_approval_updated', (ev) => {
    if (isTeammateSession()) return;
    try {
      const d = ev.data ? JSON.parse(ev.data) : null;
      const ap = d?.approval || d;
      if (ap?.status === 'pending' || d?.action === 'requested') {
        playCue('proposal');
        if (ap?.agent) {
          showToast(`Computer use approval requested by @${ap.agent}`, 'info', 3600);
        }
      }
    } catch {
      /* ignore malformed computer_approval_updated */
    }
    loadNeedsYou().catch(() => {});
    if ($('settingsDialog')?.open && state.settingsTab === 'safety') {
      loadComputerUseStatus().catch(() => {});
    }
  });

  es.addEventListener('owner_mention', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      playCue('mention');
      const key = payload?.seq ? `mention:${payload.seq}` : '';
      if (!key || !state.notifiedEventKeys.has(key)) {
        if (key) state.notifiedEventKeys.add(key);
        sendDesktopNotification('owner_mention', payload, () => {
          jumpToMessageInChannel(Number(payload.seq), payload.channel || null);
        });
      }
    } catch {
      /* ignore malformed */
    }
  });

  es.addEventListener('approval_requested', (ev) => {
    try {
      const { approval } = JSON.parse(ev.data);
      playCue('proposal');
      loadAttention();
      loadNeedsYou().catch(() => {});
      if (approval) sendDesktopNotification('approval', approval, () => jumpToApprovalById(approval.id));
    } catch {
      /* ignore */
    }
  });

  es.addEventListener('approval_resolved', () => {
    loadAttention();
    loadNeedsYou().catch(() => {});
  });

  es.addEventListener('run_finished', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      if (data?.status === 'error') {
        playCue('alert');
        sendDesktopNotification('run_error', data, () => {
          if (data.message_seq) {
            switchView('chat');
            jumpToMessage(Number(data.message_seq));
          }
        });
      } else if (data?.status === 'done') {
        playCue('done');
      }
      // Flush any pending burst frame immediately so final run_finished state is never delayed
      flushSseBurstPaintNow();
      loadUsageData().catch(() => {});
      if ($('needsYouDrawer')?.open && !isTeammateSession()) {
        loadUsageWindows().catch(() => {});
      }
    } catch {
      /* ignore */
    }
  });

  es.addEventListener('term_start', (ev) => {
    try {
      const run = JSON.parse(ev.data);
      if (!run?.id) return;
      const entry = { ...run, status: 'running', chunks: Array.isArray(run.chunks) ? run.chunks : [] };
      state.terminalRuns = [entry, ...state.terminalRuns.filter((r) => r.id !== run.id)].slice(0, 30);
      state.terminalActiveRunId = run.id;
      if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
    } catch {
      /* ignore */
    }
  });

  es.addEventListener('term_chunk', (ev) => {
    try {
      const d = JSON.parse(ev.data);
      const id = d.id || d.run_id;
      if (!id) return;
      let run = state.terminalRuns.find((r) => r.id === id);
      if (!run) {
        run = { id, command: d.command || '', status: 'running', chunks: [] };
        state.terminalRuns.unshift(run);
      }
      const chunk = { stream: d.stream || 'stdout', text: d.text || '', segments: d.segments };
      run.chunks = [...(run.chunks || []), chunk].slice(-300);
      if ((state.terminalOpen || state.splitMode === 'terminal') && state.terminalActiveRunId === id) {
        scheduleSseBurstPaint({ termOutput: true });
      }
    } catch {
      /* ignore */
    }
  });

  es.addEventListener('term_exit', (ev) => {
    try {
      const d = JSON.parse(ev.data);
      const id = d.id || d.run_id;
      const run = state.terminalRuns.find((r) => r.id === id);
      if (run) {
        run.status = d.status || (d.signal ? 'killed' : 'exited');
        run.exitCode = d.exitCode ?? d.code ?? 0;
      }
      ssePaintDirty.termOutput = false;
      if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
    } catch {
      /* ignore */
    }
  });

  es.onerror = () => {
    es.close();
    state.es = null;
    state.sseHadDrop = true;
    clearTimeout(state.offlineGraceTimer);
    // 2s grace timer before flashing Offline during fast restarts or WebView2 reconnects
    state.offlineGraceTimer = setTimeout(() => {
      if (!state.es || state.es.readyState !== EventSource.OPEN) {
        setConnectionState('offline', 'Reconnecting…');
        const banner = $('reconnectBanner');
        const bannerText = $('reconnectBannerText');
        if (bannerText) bannerText.textContent = 'Connection lost — reconnecting to local Agent Hub…';
        if (banner) banner.classList.remove('hidden');
      }
    }, 2000);
    state.reconnectTimer = setTimeout(() => {
      state.reconnectDelay = Math.min(15000, Math.round(state.reconnectDelay * 1.6));
      connectSSE();
    }, state.reconnectDelay);
  };
}

// ---------------- Composer, Screenshots, Slash Commands & @Mention Autocomplete ----------------

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const screenshotDrafts = { room: null, thread: null };
let sendingMessage = false;
let sendingThread = false;

function screenshotDom(target = 'room') {
  return target === 'thread'
    ? { wrap: $('threadScreenshotDraft'), preview: $('threadScreenshotPreview'), status: $('threadScreenshotStatus') }
    : { wrap: $('screenshotDraft'), preview: $('screenshotPreview'), status: $('screenshotStatus') };
}

function clearScreenshot(target = 'room') {
  screenshotDrafts[target] = null;
  const dom = screenshotDom(target);
  if (!dom.wrap) return;
  dom.wrap.classList.add('hidden');
  dom.preview.replaceChildren();
  dom.status.textContent = '';
}

function clearScreenshotForOtherChannel() {
  if (screenshotDrafts.room && screenshotDrafts.room.channel !== composerChannel()) clearScreenshot('room');
}

function extractClipboardImages(clipboardData) {
  const fromFiles = Array.from(clipboardData?.files || []).filter((file) => file.type?.startsWith('image/'));
  if (fromFiles.length) return fromFiles;
  const fromItems = [];
  for (const item of Array.from(clipboardData?.items || [])) {
    if (item.kind === 'file' && item.type?.startsWith('image/')) {
      const f = item.getAsFile?.();
      if (f) fromItems.push(f);
    }
  }
  return fromItems;
}

function renderScreenshotDraft(target) {
  const draft = screenshotDrafts[target];
  if (!draft?.items.length) return clearScreenshot(target);
  const dom = screenshotDom(target);
  dom.wrap.classList.remove('hidden');
  const previews = draft.items.map((item, index) => {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'draft-thumbnail';
    remove.title = `Remove image ${index + 1}`;
    remove.setAttribute('aria-label', remove.title);
    if (item.url) {
      const img = new Image();
      img.alt = '';
      img.src = item.url;
      remove.append(img);
    } else {
      remove.textContent = 'Reading…';
    }
    remove.addEventListener('click', () => {
      if (screenshotDrafts[target] !== draft || (target === 'thread' ? sendingThread : sendingMessage)) return;
      draft.items = draft.items.filter((candidate) => candidate !== item);
      renderScreenshotDraft(target);
    });
    return remove;
  });
  dom.preview.replaceChildren(...previews);
  const count = draft.items.length;
  dom.status.textContent = draft.items.some((item) => !item.url)
    ? 'Reading images…' : `${count} ${count === 1 ? 'image' : 'images'} ready`;
}

function attachImageFiles(files, target) {
  if (!files.length || (target === 'thread' ? sendingThread : sendingMessage)) return;
  const channel = target === 'thread' ? state.threadData?.root?.channel : composerChannel();
  if (!channel) return;
  if (target === 'room') clearScreenshotForOtherChannel();
  const draft = screenshotDrafts[target] || { channel, items: [] };
  if (files.length + draft.items.length > MAX_SCREENSHOTS) return showToast(`Attach up to ${MAX_SCREENSHOTS} images per message.`, 'info');
  if (files.some((file) => !ALLOWED_IMAGE_TYPES.has(file.type))) return showToast('Choose PNG, JPEG, WebP, or GIF images.', 'error');
  if (files.some((file) => !file.size || file.size > MAX_SCREENSHOT_BYTES)) return showToast('Each image must be 8 MB or smaller.', 'error');
  const bytes = [...files, ...draft.items].reduce((total, item) => total + item.size, 0);
  if (bytes > MAX_GALLERY_BYTES) return showToast('Choose up to 24 MB of images per message.', 'error');

  screenshotDrafts[target] = draft;
  for (const file of files) {
    const item = { size: file.size, url: null };
    draft.items.push(item);
    const reader = new FileReader();
    reader.onload = () => {
      if (screenshotDrafts[target] !== draft || !draft.items.includes(item)) return;
      item.url = reader.result;
      renderScreenshotDraft(target);
    };
    reader.onerror = () => {
      if (screenshotDrafts[target] !== draft || !draft.items.includes(item)) return;
      draft.items = draft.items.filter((candidate) => candidate !== item);
      renderScreenshotDraft(target);
      showToast('Could not read an image. Please attach it again.', 'error');
    };
    reader.readAsDataURL(file);
  }
  renderScreenshotDraft(target);
}

function pasteScreenshot(event, target = 'room') {
  const dt = event.clipboardData;
  const images = extractClipboardImages(dt);
  if (images.length) {
    event.preventDefault();
    attachImageFiles(images, target);
    return;
  }
  const otherFiles = Array.from(dt?.files || []).filter((f) => !f.type?.startsWith('image/'));
  if (otherFiles.length && target === 'room') {
    event.preventDefault();
    attachAnyFiles(otherFiles, target);
  }
}

function screenshotPayload(draft) {
  if (!draft) return {};
  const images = draft.items.map((item) => item.url.split(',')[1]);
  return images.length === 1 ? { screenshot: images[0] } : { screenshots: images };
}

async function executeSlashCommand(parsed) {
  if (parsed.error) {
    showToast(parsed.error, 'error');
    return false;
  }
  if (parsed.command === 'help') {
    showToast('Commands: /add, /kick, /members, /handoff, /model, /effort, /speed, /context, /mode, /compare, /blind, /diff, /terminal, /compact, /rewind, /fork, /automations, /skills, /new, /stop, /inspect, /board, /secrets, /worktrees, /usage, /claim, /memory, /keys, /feedback, /about', 'info', 6500);
    return true;
  }
  if (parsed.command === 'handoff') {
    // A command typed in the room follows its reply target, even with a different thread open.
    return executeThreadHandoff(parsed, { channel: composerChannel(), reply_to: state.replyTo || undefined });
  }
  if (parsed.command === 'add' || parsed.command === 'invite') {
    return setChannelMember(parsed.agentId, 'add', composerChannel());
  }
  if (parsed.command === 'kick' || parsed.command === 'remove') {
    return setChannelMember(parsed.agentId, 'kick', composerChannel());
  }
  if (parsed.command === 'members') {
    const ch = composerChannel();
    const chDisplay = channelLabel(ch);
    openRoomRoster({ expandAdd: false });
    const fresh = await loadChannelMembers(ch);
    const roster = fresh || activeChannelRoster(ch);
    const buckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
      reachability: state.reachability,
      channel: ch,
      channelRoster: roster,
    });
    const list = Array.isArray(roster.effective_all) ? roster.effective_all : buckets.activeInRoomIds;
    const policyTag = roster.restricted ? ' · Only invited' : '';
    if (list.length) {
      showToast(`#${chDisplay} (${list.length}${policyTag}): ${list.map((id) => `@${id}`).join(', ')}`, 'info', 4500);
    } else {
      showToast(`No AIs in #${chDisplay} yet${policyTag} — use /add @agent or + Add AI`, 'info', 4000);
    }
    return true;
  }
  if (parsed.command === 'diff') {
    if (state.uiMode === 'simple') {
      showGitChanges();
      return true;
    }
    await openDiffDrawer();
    return true;
  }
  if (parsed.command === 'terminal') {
    if (state.uiMode === 'simple') return showToast('Switch to Full mode to open the terminal.', 'info'), true;
    toggleTerminalDrawer();
    return true;
  }
  if (parsed.command === 'automations' || parsed.command === 'skills') {
    if (state.uiMode === 'simple') return showToast('Switch to Full mode to manage Routines & Skills.', 'info'), true;
    state.automationsTab = parsed.command === 'skills' ? 'skills' : 'routines';
    switchView('automations');
    return true;
  }
  if (parsed.command === 'compact') {
    const ch = composerChannel();
    if (parsed.agentId) {
      await compactAgentSession(parsed.agentId, ch);
      showToast(`Compacted session context for @${parsed.agentId}`, 'success');
    } else {
      await api(`/api/channels/${encodeURIComponent(ch)}/compact`, {
        method: 'POST',
        body: JSON.stringify({ summary: parsed.value || undefined, workspace_id: state.workspaceId }),
      });
      showToast(`Compacted context for #${channelLabel(ch)}`, 'success');
    }
    return true;
  }
  if (parsed.command === 'rewind') {
    const lastMsg = [...state.messages].reverse().find((m) => !m.deleted_at);
    if (!lastMsg) return showToast('No turn to rewind in this room.', 'info'), true;
    openRewindDialog(lastMsg.seq, lastMsg.meta?.checkpoint_before || lastMsg.meta?.checkpoint_after || '');
    return true;
  }
  if (parsed.command === 'fork') {
    const lastMsg = [...state.messages].reverse().find((m) => !m.deleted_at);
    if (!lastMsg) return showToast('No messages to fork yet.', 'info'), true;
    openForkDialog(lastMsg.seq);
    return true;
  }
  if (parsed.command === 'secrets') {
    switchView('findings');
    setLedgerTab('secrets');
    return true;
  }
  if (parsed.command === 'worktrees') {
    switchView('claims');
    setClaimsViewMode('worktrees');
    return true;
  }
  if (parsed.command === 'usage') {
    openUsageDialog();
    return true;
  }
  if (parsed.command === 'keys') {
    openShortcutsDialog();
    return true;
  }
  if (parsed.command === 'feedback') {
    openFeedbackDialog();
    return true;
  }
  if (parsed.command === 'about' || parsed.command === 'version') {
    openAboutDialog();
    return true;
  }
  if (parsed.command === 'blind' || (parsed.command === 'compare' && (parsed.blind || state.blindCompose))) {
    const ch = composerChannel();
    const mentionLine = parsed.agents.map((a) => `@${a}`).join(' ');
    const posted = await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({
        channel: ch,
        sender: $('senderSelect').value,
        to: parsed.agents,
        kind: 'chat',
        subject: `Blind Compare: ${parsed.agents.map((a) => `@${a}`).join(' vs ')}`,
        body: `${mentionLine}\n\n${parsed.value}`,
        meta: {
          compare: true,
          blind_compare: true,
        },
        wake: true,
      }),
    });
    state.blindCompose = false;
    const seq = Number(posted?.message?.seq || 0);
    if (posted?.delivery && seq) {
      state.deliveryBySeq.set(seq, posted.delivery);
      setTimeout(() => syncMessageWakeBar(seq), 80);
    }
    showToast(
      `Blind round started for ${parsed.agents.map((a) => `@${a}`).join(', ')}${seq ? ` (#${seq})` : ''} — sealed until everyone submits`,
      'success',
      3800,
    );
    if (seq) {
      state.threadCompareMode = 'grid';
      openThread(seq);
    }
    return true;
  }
  if (parsed.command === 'compare') {
    const ch = composerChannel();
    const res = await api('/api/runner/compare', {
      method: 'POST',
      body: JSON.stringify({
        channel: ch,
        agents: parsed.agents,
        prompt: parsed.value,
        sender: $('senderSelect').value,
      }),
    });
    showToast(`Compare dispatched to ${parsed.agents.map((a) => `@${a}`).join(', ')} (#${res.root_seq})`, 'success', 3500);
    if (res.root_seq) {
      state.threadCompareMode = 'grid';
      openThread(res.root_seq);
    }
    return true;
  }
  if (parsed.command === 'board') {
    switchView('board');
    return true;
  }
  if (parsed.command === 'claim') {
    switchView('claims');
    $('newClaimForm').classList.remove('hidden');
    $('claimTargetInput').value = parsed.value;
    $('claimTargetInput').focus();
    return true;
  }
  if (parsed.command === 'memory') {
    const ch = composerChannel();
    await api('/api/memory', {
      method: 'POST',
      body: JSON.stringify({ content: parsed.value, scope: 'room', channel: ch }),
    });
    showToast(`Saved note to #${ch} room memory`, 'success');
    return true;
  }
  if (parsed.command === 'inspect') {
    const targetId = parsed.agentId || state.agents.find((a) => a.id !== 'system' && a.id !== state.publicConfig.defaultHuman)?.id;
    if (!targetId) {
      showToast('No agent available to inspect', 'info');
      return false;
    }
    await openKitchenInspector(targetId);
    return true;
  }
  if (parsed.requiresConfirmation) {
    showToast(`Confirm Timed YOLO for @${parsed.agentId} in the agent dialog.`, 'info', 4000);
    await openAgentsModal(parsed.agentId);
    return true;
  }
  if (parsed.command === 'new') {
    await resetManagedAgent(parsed.agentId);
    showToast(`@${parsed.agentId} will start a fresh native session`, 'success');
    return true;
  }
  if (parsed.command === 'stop') {
    await interruptManagedAgent(parsed.agentId);
    showToast(`Interrupting @${parsed.agentId}…`, 'info');
    return true;
  }
  if (parsed.patch) {
    await patchManagedAgent(parsed.agentId, parsed.patch);
    showToast(`@${parsed.agentId} · ${parsed.command} → ${parsed.value || 'default'}`, 'success');
    return true;
  }
  return false;
}

async function sendCurrentMessage() {
  if (sendingMessage || $('msgInput').disabled) return;
  clearScreenshotForOtherChannel();
  const draft = screenshotDrafts.room;
  if (draft?.items.some((item) => !item.url)) return showToast('Wait for the image previews before sending.', 'info');
  if (state.fileAttachments.some((f) => f.uploading)) return showToast('Wait for file uploads to finish before sending.', 'info');
  let rawBody = $('msgInput').value.trim();
  const chips = state.diffChips.slice();
  const attachedFiles = state.fileAttachments.filter((f) => f.id);
  if (!rawBody && !draft && !chips.length && !attachedFiles.length) return;

  if (!draft && !chips.length && rawBody.startsWith('/')) {
    const snap = runnerSnapshot();
    const activeChef = resolveActiveChef(rawBody, { selectedChefId: state.selectedChefId, managedAgents: snap.agents });
    const parsed =
      parseHandoffSlashCommand(rawBody) ||
      parseSlashCommand(rawBody, {
        defaultAgentId: activeChef?.config?.id || null,
        managedIds: snap.agents.map((a) => a.config.id),
      });
    if (parsed) {
      try {
        const ok = await executeSlashCommand(parsed);
        if (ok) {
          $('msgInput').value = '';
          syncComposerRows($('msgInput'), 2, 8);
          persistCurrentDraft(composerChannel());
          hideMentionPopup();
          updateNotifyBar();
          renderKitchenBarUI();
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    // Expand workspace custom /skills
    const skillMatch = /^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(rawBody);
    if (skillMatch) {
      const slug = skillMatch[1].toLowerCase();
      const argsText = (skillMatch[2] || '').trim();
      const skill = (state.skills || []).find((s) => String(s.id || s.slug || s.name || '').toLowerCase() === slug);
      if (skill?.prompt) {
        const tpl = String(skill.prompt);
        rawBody = tpl.includes('$ARGUMENTS')
          ? tpl.replace(/\$ARGUMENTS/g, argsText)
          : argsText
            ? `${tpl}\n\n${argsText}`
            : tpl;
      }
    }
  }

  const channel = state.channel === 'all' ? $('postChannelSelect').value || defaultChannelForWorkspace() : state.channel;
  const typedFiles = $('filesInput')
    .value.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const chipFiles = chips.map((c) => `${c.file}:L${c.line}`);
  const files = [...new Set([...typedFiles, ...chipFiles])];

  let body = rawBody;
  if (chips.length) {
    const chipLines = chips.map((c) => {
      const ref = `\`${c.file}:L${c.line}\``;
      if (c.comment) return `- ${ref}: ${c.comment}`;
      return c.lineText ? `- ${ref}: \`${c.lineText.slice(0, 120)}\`` : `- ${ref}`;
    });
    const block = `**Review comments:**\n${chipLines.join('\n')}`;
    body = body ? `${body}\n\n${block}` : block;
  }

  const ackRequired = Boolean($('reqAckToggle')?.checked);
  const deliveryMode = $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer';
  const isPlanOn = Boolean(state.planModeByChannel[channel]);
  const chWt = state.channelWorktrees[channel];
  const overrides = isPlanOn || chWt?.worktree_path
    ? { ...(isPlanOn ? { planMode: true, approvalMode: 'plan' } : {}), ...(chWt?.worktree_path ? { worktreeCwd: chWt.worktree_path } : {}) }
    : undefined;

  let blindTargets = [];
  if (state.blindCompose) {
    const snapForBlind = runnerSnapshot();
    const resolvedBlind = resolveRecipients(body, {
      agents: state.agents,
      managed: managedAgentStates(),
      aliases: state.publicConfig.aliases || {},
      defaultHuman: state.publicConfig.defaultHuman || 'human',
      sender: $('senderSelect').value,
      channel,
      channelLabel: channelLabel(channel),
      reachability: state.reachability,
      channelRoster: activeChannelRoster(channel),
      runnersPaused: Boolean(snapForBlind?.paused),
      deliveryMode,
      liveRuns: Array.isArray(snapForBlind?.liveRuns)
        ? snapForBlind.liveRuns
        : Array.isArray(snapForBlind?.live)
          ? snapForBlind.live
          : [],
    });
    blindTargets = resolvedBlind.recipients
      .filter((r) => !r.blockedInChannel && r.id && r.id !== state.publicConfig.defaultHuman)
      .map((r) => r.id);
  }
  const sendAsBlind = Boolean(state.blindCompose && blindTargets.length >= 2);

  sendingMessage = true;
  $('sendBtn').disabled = true;
  try {
    const posted = await api('/api/messages', {
      method: 'POST',
      ...(draft ? { headers: { 'Content-Type': 'application/json', 'X-Hub-Screenshot': '1' } } : {}),
      body: JSON.stringify({
        channel,
        sender: $('senderSelect').value,
        kind: $('kindSelect').value,
        subject: $('subjectInput').value.trim(),
        reply_to: state.replyTo,
        files,
        body,
        ack_required: ackRequired,
        delivery_mode: deliveryMode,
        ...(sendAsBlind ? { to: blindTargets, meta: { compare: true, blind_compare: true } } : {}),
        ...(attachedFiles.length ? { attachments: attachedFiles.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, size: a.size })) } : {}),
        ...(overrides ? { overrides } : {}),
        ...screenshotPayload(draft),
        wake: true,
      }),
    });
    state.blindCompose = false;
    if (sendAsBlind && posted?.message?.seq) {
      state.threadCompareMode = 'grid';
      openThread(posted.message.seq);
    }
    if (posted?.delivery && posted?.message?.seq) {
      const seq = Number(posted.message.seq);
      state.deliveryBySeq.set(seq, posted.delivery);
      if (state.deliveryBySeq.size > 100) {
        const oldest = state.deliveryBySeq.keys().next().value;
        state.deliveryBySeq.delete(oldest);
      }
      setTimeout(() => syncMessageWakeBar(seq), 80);
      if (Array.isArray(posted.delivery.undelivered) && posted.delivery.undelivered.length) {
        const first = posted.delivery.undelivered[0];
        showToast(`@${first.agent} not woken: ${first.reason || 'unavailable'}`, 'info', 4200);
      }
    }
    if (draft && screenshotDrafts.room === draft) clearScreenshot('room');
    if (attachedFiles.length) clearFileAttachments();
    if (chips.length) {
      state.diffChips = [];
      renderDiffChipsBar();
    }
    if ($('reqAckToggle')) $('reqAckToggle').checked = false;
    if ($('deliveryModeSelect')) $('deliveryModeSelect').value = 'steer';
    if (channel !== composerChannel() || $('msgInput').value.trim() !== rawBody) {
      state.drafts = saveChannelDraft(window.localStorage, channel, '', state.workspaceId);
      renderChannels();
      return;
    }
    $('msgInput').value = '';
    syncComposerRows($('msgInput'), 2, 8);
    persistCurrentDraft(channel);
    $('subjectInput').value = '';
    updateNotifyBar();
    renderKitchenBarUI();
    $('filesInput').value = '';
    $('filesRow').classList.add('hidden');
    state.replyTo = null;
    $('replyBanner').classList.add('hidden');
    hideMentionPopup();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    sendingMessage = false;
    syncArchivedComposer();
    $('msgInput').focus();
  }
}

function composerChannel() {
  return state.channel === 'all' ? $('postChannelSelect').value || defaultChannelForWorkspace() : state.channel;
}

/** Who the current draft will reach, with one-click fixes for handles that reach nobody. */
function updateNotifyBar() {
  const bar = $('notifyBar');
  if (!bar) return;
  const ch = composerChannel();
  const snap = runnerSnapshot();
  const result = resolveRecipients($('msgInput').value, {
    agents: state.agents,
    managed: managedAgentStates(),
    aliases: state.publicConfig.aliases || {},
    defaultHuman: state.publicConfig.defaultHuman || 'human',
    sender: state.currentSender,
    channel: ch,
    channelLabel: channelLabel(ch),
    reachability: state.reachability,
    channelRoster: activeChannelRoster(ch),
    runnersPaused: Boolean(snap?.paused),
    deliveryMode: $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer',
    liveRuns: Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [],
  });
  const rawDraft = $('msgInput').value;
  const draftTrim = rawDraft.trim();
  const isSlashBlind =
    /^\/(?:blind\b|compare\s+(?:--blind|-b)\b)/i.test(draftTrim) ||
    /^\/compare\s+(?:@[a-z0-9_-]+\s+)+(?:--blind|-b)\b/i.test(draftTrim);
  const eligibleBlindTargets = result.recipients.filter(
    (r) => !r.blockedInChannel && r.id && r.id !== state.publicConfig.defaultHuman,
  );
  if (!isSlashBlind && eligibleBlindTargets.length < 2 && state.blindCompose) {
    state.blindCompose = false;
  }
  const blindControlHtml = isSlashBlind
    ? `<span class="notify-blind-pill is-active" title="Answers stay sealed until every mentioned AI submits">${iconSvg('eyeOff')}<span>Blind · sealed until all submit</span></span>`
    : eligibleBlindTargets.length >= 2
      ? `<button type="button" class="notify-blind-toggle${state.blindCompose ? ' is-active' : ''}" data-toggle-blind-compose="1" aria-pressed="${state.blindCompose ? 'true' : 'false'}" title="Seal answers until every mentioned AI submits (prevents anchoring)">${iconSvg('eyeOff')}<span>${state.blindCompose ? 'Blind ON' : 'Blind mode'}</span></button>`
      : '';
  const html = renderNotifyBar(result, { uiMode: state.uiMode }) + blindControlHtml;
  bar.innerHTML = html;
  bar.classList.toggle('hidden', !html);
  const hasBlocked = result.recipients.some((r) => r.blockedInChannel);
  const emptyAll = Boolean(result.everyone && (!result.everyoneTargets || result.everyoneTargets.length === 0));
  bar.classList.toggle('has-problem', result.problems.length > 0 || hasBlocked || emptyAll);
}

function setComposerOptionsOpen(open) {
  $('composerOptions').classList.toggle('hidden', !open);
  $('composerOptionsBtn').setAttribute('aria-expanded', String(open));
  $('composerOptionsBtn').classList.toggle('active-toggle', open);
  try {
    localStorage.setItem('ahub_composer_options', open ? '1' : '0');
  } catch {
    /* per-viewer convenience only */
  }
}

/** Enter sends; Shift+Enter inserts a newline; keys pressed during IME composition never send. */
function isSendKey(e) {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}

let fileSearchTimer = null;
let fileSearchSeq = 0;

function hideMentionPopup() {
  $('mentionPopup').classList.add('hidden');
  state.mentionMatches = [];
  state.fileMentionMatches = [];
  state.slashMatches = [];
  state.popupMode = null;
  state.mentionIdx = 0;
}

function renderMentionAndFilePopup() {
  const agents = state.mentionMatches || [];
  const files = state.fileMentionMatches || [];
  const combined = [
    ...agents.map((a) => ({ kind: 'agent', item: a })),
    ...files.map((f) => ({ kind: 'file', item: f })),
  ];
  if (!combined.length) {
    hideMentionPopup();
    return;
  }
  state.popupMode = 'mention';
  state.mentionIdx = Math.max(0, Math.min(state.mentionIdx, combined.length - 1));
  let idx = 0;
  let html = '';
  if (agents.length) {
    if (files.length) html += '<div class="mention-group-label mono-meta">@Agents</div>';
    html += agents
      .map((c) => {
        const cur = idx++;
        return `<button type="button" class="mention-option ${cur === state.mentionIdx ? 'selected' : ''}" data-pick-mention="${escHtml(c.id)}">
          <span class="mention-who">${c.label && c.label !== 'role' ? `<strong>${escHtml(c.label)}</strong> ` : ''}@${escHtml(c.id)}</span>
          <span class="mono-meta">${escHtml(c.status)}</span>
        </button>`;
      })
      .join('');
  }
  if (files.length) {
    html += '<div class="mention-group-label mono-meta">@Files</div>';
    html += files
      .map((f) => {
        const cur = idx++;
        const fp = typeof f === 'string' ? f : f.path || '';
        const name = typeof f === 'object' && f.name ? f.name : fp.split('/').pop();
        const dir = typeof f === 'object' && f.dir ? f.dir : '';
        return `<button type="button" class="mention-option ${cur === state.mentionIdx ? 'selected' : ''}" data-pick-file="${escHtml(fp)}">
          <span class="mention-who">${iconSvg('file')} <strong>${escHtml(name)}</strong></span>
          <span class="mono-meta">${escHtml(dir || fp)}</span>
        </button>`;
      })
      .join('');
  }
  $('mentionPopup').innerHTML = html;
  $('mentionPopup').classList.remove('hidden');
}

function updateMentionAutocomplete() {
  const box = $('msgInput');
  const pos = box.selectionStart;
  const before = box.value.slice(0, pos);

  // Slash command & custom /skills completion when the draft starts with `/`
  if (before.startsWith('/')) {
    const slashHits = matchSlashCommands(before, {
      skills: state.skills,
      simpleMode: state.uiMode === 'simple',
    });
    const slashTail = before.slice(1);
    if (!isTeammateSession() && !/\s/.test(slashTail) && 'handoff'.startsWith(slashTail.toLowerCase()) && !slashHits.some((c) => c.title === '/handoff' || c.title === '/handoff @agent [note]')) {
      slashHits.unshift({
        insert: '/handoff @',
        title: '/handoff @agent [note]',
        hint: 'Hand off thread to another agent with portable context',
        usage: '/handoff @agent [note]',
        zeroArg: false,
      });
    }
    if (slashHits.length) {
      state.popupMode = 'slash';
      state.slashMatches = slashHits.slice(0, 8);
      state.mentionMatches = [];
      state.fileMentionMatches = [];
      state.mentionIdx = Math.min(state.mentionIdx, state.slashMatches.length - 1);
      $('mentionPopup').innerHTML = state.slashMatches
        .map(
          (c, i) =>
            `<button type="button" class="mention-option ${i === state.mentionIdx ? 'selected' : ''}" data-pick-slash="${escHtml(c.insert)}" data-zero-arg="${c.zeroArg ? '1' : '0'}">
               <span class="mention-who"><strong>${escHtml(c.title)}</strong>${c.isSkill ? ' <span class="tag-pill">skill</span>' : ''}</span>
               <span class="mono-meta">${escHtml(c.hint)}</span>
             </button>`,
        )
        .join('');
      $('mentionPopup').classList.remove('hidden');
      return;
    }
  }

  const match = /(?:^|[\s(])@([a-zA-Z0-9_./-]*)$/.exec(before);
  if (!match) {
    hideMentionPopup();
    return;
  }
  const query = match[1].toLowerCase();
  const roleNames = [...new Set(Object.values(managedAgentStates()).map((m) => m.config.role))].filter(
    (r) => r && !state.agents.some((a) => a.id === r),
  );
  const activeChannel = composerChannel();
  const activeChDisplay = channelLabel(activeChannel);
  const activeRoster = activeChannelRoster(activeChannel);
  const reachAgents = Array.isArray(state.reachability?.agents) ? state.reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const snap = runnerSnapshot();
  const managedMap = managedAgentStates();
  const liveRunList = Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [];
  const busyAgents = new Set(liveRunList.map((r) => String(r?.agent || '').toLowerCase()).filter(Boolean));
  const deliveryModeVal = $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer';
  const reachStatusText = (r, id = '') => {
    const low = String(id || r?.id || '').toLowerCase();
    const m = managedMap[id] || managedMap[low] || null;
    if (m) {
      if (snap?.paused) return 'runners paused';
      if (m.state?.budget_paused || m.state?.status === 'budget_paused') return 'budget paused';
      if (m.state?.auth_paused) return 'auth paused · /login';
      if (busyAgents.has(low) || m.state?.status === 'running' || m.state?.status === 'awaiting_approval') {
        return `busy · will ${deliveryModeVal}`;
      }
    }
    if (!r) return '';
    if (r.auth_paused) return 'auth paused · /login';
    if (r.state === 'listening') return 'listening';
    if (r.state === 'push') return 'live push';
    if (r.state === 'auto_wake') return 'auto-wake';
    return r.cli_id ? 'manual' : 'manual IDE';
  };
  const registeredIds = new Set(state.agents.map((a) => String(a.id).toLowerCase()));
  const memberHint = (id, agentObj = null) => {
    const mem = getAgentChannelMembership(id, {
      channelRoster: activeRoster,
      reachability: state.reachability,
      channel: activeChannel,
      agent: agentObj,
    });
    if (mem === 'kicked' || (activeRoster.restricted && mem !== 'member')) return `not in #${activeChDisplay}`;
    return '';
  };
  const autoWakeExtras = reachAgents
    .filter((r) => r?.id && !registeredIds.has(String(r.id).toLowerCase()) && (r.state === 'auto_wake' || r.cli_id))
    .map((r) => ({
      id: r.id,
      label: r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : '',
      status: memberHint(r.id) || reachStatusText(r) || 'auto-wake',
    }));
  const allPreviewCount = Array.isArray(activeRoster.effective_all)
    ? activeRoster.effective_all.filter((id) => id !== String(state.currentSender || '').toLowerCase() && id !== String(state.publicConfig.defaultHuman || 'human').toLowerCase()).length
    : computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
        reachability: state.reachability,
        channel: activeChannel,
        channelRoster: activeRoster,
      }).activeInRoomCount;
  const candidates = [
    ...state.agents
      .filter((a) => !a.metadata?.removed_at && !a.metadata?.retired_at)
      .map((a) => {
        const d = describeParticipant(a);
        const reach = reachById.get(String(a.id).toLowerCase()) || null;
        const who = a.id === state.publicConfig.defaultHuman ? 'You' : state.uiMode === 'simple' ? '' : d.label;
        const notInRoom = a.id === state.publicConfig.defaultHuman ? '' : memberHint(a.id, a);
        const st = a.id === state.publicConfig.defaultHuman ? '' : notInRoom || reachStatusText(reach, a.id) || a.status;
        return { id: a.id, label: a.display_name && a.display_name !== a.id ? a.display_name : '', status: [who, st].filter(Boolean).join(' · ') };
      }),
    ...autoWakeExtras,
    ...roleNames.flatMap((r) => [
      { id: r, label: 'role', status: 'role · least busy' },
      { id: `${r}*`, label: 'role', status: 'role · all instances' },
    ]),
    {
      id: 'all',
      label: allPreviewCount > 0
        ? `Notify ${allPreviewCount} ${allPreviewCount === 1 ? 'AI' : 'AIs'} in #${activeChDisplay}`
        : `No AIs in #${activeChDisplay} yet`,
      status: 'room',
    },
  ].filter((c) => c.id !== 'system' && !query.includes('/') && !query.includes('.') && c.id.toLowerCase().startsWith(query));

  const exactIndex = candidates.findIndex((candidate) => candidate.id.toLowerCase() === query);
  if (exactIndex > 0) {
    const [exact] = candidates.splice(exactIndex, 1);
    candidates.unshift(exact);
  }
  state.slashMatches = [];
  state.mentionMatches = candidates.slice(0, 6);

  if (state.uiMode !== 'simple') {
    clearTimeout(fileSearchTimer);
    const reqId = ++fileSearchSeq;
    const wsId = state.workspaceId || 'default';
    if (query.length >= 1 || query.includes('/') || query.includes('.')) {
      fileSearchTimer = setTimeout(async () => {
        try {
          const res = await api(`/api/workspaces/${encodeURIComponent(wsId)}/files?q=${encodeURIComponent(query)}&limit=8`);
          if (reqId !== fileSearchSeq) return;
          state.fileMentionMatches = Array.isArray(res?.files) ? res.files.slice(0, 8) : [];
          renderMentionAndFilePopup();
        } catch {
          /* ignore */
        }
      }, 90);
    } else {
      state.fileMentionMatches = [];
    }
  } else {
    state.fileMentionMatches = [];
  }

  renderMentionAndFilePopup();
}

function insertFileCompletion(filePath) {
  const box = $('msgInput');
  const pos = box.selectionStart;
  const before = box.value.slice(0, pos);
  const after = box.value.slice(pos);
  const replaced = before.replace(/@[a-zA-Z0-9_./-]*$/, `\`${filePath}\` `);
  box.value = replaced + after;
  box.focus();
  box.setSelectionRange(replaced.length, replaced.length);
  const curFiles = $('filesInput').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!curFiles.includes(filePath)) {
    $('filesInput').value = [...curFiles, filePath].join(', ');
  }
  hideMentionPopup();
  syncComposerRows(box, 2, 8);
  persistCurrentDraft();
  updateNotifyBar();
}

function insertSlashCompletion(insertText) {
  const box = $('msgInput');
  box.value = insertText;
  box.focus();
  box.setSelectionRange(insertText.length, insertText.length);
  hideMentionPopup();
  updateMentionAutocomplete();
}

function insertMentionCompletion(agentId) {
  const box = $('msgInput');
  const pos = box.selectionStart;
  const before = box.value.slice(0, pos);
  const after = box.value.slice(pos);
  const replaced = before.replace(/@[a-zA-Z0-9_-]*$/, `@${agentId} `);
  box.value = replaced + after;
  box.focus();
  box.setSelectionRange(replaced.length, replaced.length);
  hideMentionPopup();
  syncComposerRows(box, 2, 8);
  persistCurrentDraft();
  updateNotifyBar();
  renderKitchenBarUI();
}

// ---------------- Connect Apps Modal ----------------

let connectPreviewReq = 0;
let connectPreviewTimer = null;

function setupClientById(clientId) {
  const list = Array.isArray(state.setupClientsData?.clients) ? state.setupClientsData.clients : [];
  return list.find((c) => c && c.id === clientId) || null;
}

function configuredClientIds() {
  const list = Array.isArray(state.setupClientsData?.clients) ? state.setupClientsData.clients : [];
  return new Set(list.filter((c) => c && c.configured).map((c) => c.id));
}

function isAutoSetupClient(clientId) {
  return Boolean(CONNECT_APPS.find((a) => a.id === clientId)?.cliClient);
}

function cleanConnectAgent() {
  const raw = state.connectAgent || $('connectAgentName')?.value?.trim() || defaultConnectHandle(state.connectClient);
  return String(raw || 'claude').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '') || 'claude';
}

function clearMintedToken() {
  state.mintedToken = null;
  if ($('mintedTokenValue')) $('mintedTokenValue').textContent = '';
  if ($('mintedTokenBox')) $('mintedTokenBox').classList.add('hidden');
}

function renderDetectedBarUI() {
  const bar = $('detectedClientsBar');
  if (!bar) return;
  if (state.setupClientsData && Array.isArray(state.setupClientsData.clients)) {
    const html = renderSetupDetectedBar(state.setupClientsData, { applyingAll: state.setupApplyingAll });
    bar.innerHTML = html;
    bar.classList.toggle('hidden', !html);
  }
}

function renderConnectBrowser() {
  const catsEl = $('connectCategoryPills');
  const gridEl = $('connectAppGrid');
  if (catsEl) catsEl.innerHTML = renderConnectCategories(state.connectCategory, state.connectQuery);
  if (gridEl) {
    gridEl.innerHTML = renderConnectAppGrid({
      category: state.connectCategory,
      query: state.connectQuery,
      activeClient: state.connectClient,
      configuredIds: configuredClientIds(),
      uiMode: state.uiMode,
    });
  }
  $('connectSearchClear')?.classList.toggle('hidden', !String(state.connectQuery || '').trim());
}

function renderConnectSnippet() {
  const agent = cleanConnectAgent();
  const btn = $('mintTokenBtn');
  if (btn) btn.textContent = `Generate token for @${agent}`;
  const activeTok = state.mintedToken && state.mintedToken.agent_id === agent ? state.mintedToken.token : '';
  const snippet = buildConnectSnippet(state.connectClient, agent, { ...state.publicConfig, remoteAccess: state.remoteAccess }, activeTok);
  const detailEl = $('connectDetailCard');
  if (!detailEl) return;

  const activeInput = document.activeElement?.id === 'connectAgentName' ? document.activeElement : null;
  const selStart = activeInput ? activeInput.selectionStart : null;
  const selEnd = activeInput ? activeInput.selectionEnd : null;

  detailEl.innerHTML = renderConnectDetails(snippet, {
    runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
    agentName: agent,
    localSetupAvailable: state.setupLocalAvailable,
    setupClient: setupClientById(state.connectClient),
    preview: state.setupPreview,
    previewLoading: state.setupPreviewLoading,
    applying: state.setupApplying,
    applyResult: state.setupApplyResult,
    manualOpen: state.connectManualOpen,
    hooksStatus: state.setupHooksData,
    hooksAvailable: state.setupHooksAvailable,
    hooksBusy: state.setupHooksBusy,
    hooksResult: state.setupHooksResult,
    includeAsyncRewake: state.hooksIncludeAsyncRewake,
    remoteAccess: state.remoteAccess,
    remoteOriginsBusy: Boolean(state.remoteOriginsBusy),
  });

  if (activeInput) {
    const restored = $('connectAgentName');
    if (restored) {
      restored.focus();
      if (selStart != null && selEnd != null) {
        try {
          restored.setSelectionRange(selStart, selEnd);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

function updateConnectAgentInPlace(rawValue) {
  state.connectAgentCustom = true;
  state.connectAgent = String(rawValue || '');
  const agent = cleanConnectAgent();
  const btn = $('mintTokenBtn');
  if (btn) btn.textContent = `Generate token for @${agent}`;
  const activeTok = state.mintedToken && state.mintedToken.agent_id === agent ? state.mintedToken.token : '';
  const snippet = buildConnectSnippet(state.connectClient, agent, { ...state.publicConfig, remoteAccess: state.remoteAccess }, activeTok);
  if ($('connectSnippetMeta')) $('connectSnippetMeta').textContent = snippet.meta || '';
  if ($('connectSnippetCode')) $('connectSnippetCode').textContent = snippet.code || '';
  const detailEl = $('connectDetailCard');
  if (detailEl) {
    detailEl.querySelectorAll('[data-step-handle]').forEach((el) => {
      el.textContent = `@${agent}`;
    });
    detailEl.querySelectorAll('[data-setup-test-chat]').forEach((el) => {
      el.dataset.setupTestChat = agent;
    });
  }
  clearTimeout(connectPreviewTimer);
  connectPreviewTimer = setTimeout(() => {
    loadConnectPreview();
  }, 260);
}

async function loadConnectPreview() {
  const clientId = state.connectClient;
  if (!isAutoSetupClient(clientId) || !state.setupLocalAvailable) {
    state.setupPreview = null;
    state.setupPreviewLoading = false;
    return;
  }
  const reqId = ++connectPreviewReq;
  state.setupPreviewLoading = true;
  if ($('connectDialog')?.open && document.activeElement?.id !== 'connectAgentName') {
    renderConnectSnippet();
  }
  try {
    const res = await api('/api/setup/preview', {
      method: 'POST',
      body: JSON.stringify({
        client: clientId,
        agent: cleanConnectAgent(),
        action: 'connect',
      }),
    });
    if (reqId !== connectPreviewReq) return;
    state.setupPreview = res && res.ok !== false ? res : null;
  } catch (err) {
    if (reqId !== connectPreviewReq) return;
    state.setupPreview = null;
    if (err?.status === 403) {
      state.setupLocalAvailable = false;
    }
  } finally {
    if (reqId === connectPreviewReq) {
      state.setupPreviewLoading = false;
      if ($('connectDialog')?.open) renderConnectSnippet();
    }
  }
}

async function loadSetupClients({ keepApplyResult = false } = {}) {
  const bar = $('detectedClientsBar');
  try {
    const data = await api('/api/setup/clients');
    if (data && Array.isArray(data.clients)) {
      state.setupClientsData = data;
      state.setupLocalAvailable = data.local_setup_available !== false;
      if (!keepApplyResult) state.setupApplyResult = null;
      renderDetectedBarUI();
      renderConnectBrowser();
      renderConnectSnippet();
      return data;
    }
  } catch {
    // Route unavailable (e.g. legacy backend or remote access) — degrade gracefully to manual mode
    state.setupClientsData = null;
    state.setupLocalAvailable = false;
    if (bar) {
      try {
        const scan = await api('/api/runner/detected-clients');
        const html = renderDetectedClients(scan);
        bar.innerHTML = html;
        bar.classList.toggle('hidden', !html);
      } catch {
        bar.classList.add('hidden');
      }
    }
    renderConnectBrowser();
    renderConnectSnippet();
  }
  return null;
}

async function applyConnectSetup(action = 'connect') {
  const clientId = state.connectClient;
  if (!isAutoSetupClient(clientId) || state.setupApplying) return;
  const agent = cleanConnectAgent();
  state.setupApplying = true;
  state.setupApplyResult = null;
  renderConnectSnippet();
  try {
    const res = await api('/api/setup/apply', {
      method: 'POST',
      body: JSON.stringify({
        client: clientId,
        agent,
        action,
      }),
    });
    state.setupApplyResult = res || { ok: true, action, connected: action !== 'disconnect', results: [] };
    const first = Array.isArray(res?.results) ? res.results[0] : null;
    const label = first?.label || CONNECT_APPS.find((a) => a.id === clientId)?.label || clientId;
    if (res?.ok !== false && !first?.error) {
      showToast(
        action === 'disconnect' ? `Disconnected ${label}` : `Connected ${label} (backup saved)`,
        action === 'disconnect' ? 'info' : 'success',
        3200,
      );
    } else if (first?.error) {
      state.setupApplyResult = { ok: false, error: first.error };
      showToast(first.error, 'error', 4000);
    }
    await loadSetupClients({ keepApplyResult: true });
    await loadConnectPreview();
  } catch (err) {
    if (err?.status === 403) state.setupLocalAvailable = false;
    state.setupApplyResult = { ok: false, error: err?.message || 'Could not update app config automatically.' };
    showToast(err?.message || 'Automatic setup failed', 'error', 4000);
  } finally {
    state.setupApplying = false;
    renderConnectBrowser();
    renderConnectSnippet();
  }
}

async function applyConnectAllDetected() {
  if (state.setupApplyingAll || !state.setupLocalAvailable) return;
  const clients = Array.isArray(state.setupClientsData?.clients) ? state.setupClientsData.clients : [];
  const targets = clients.filter((c) => c && c.detected && !c.configured).map((c) => c.id);
  if (!targets.length) return;
  state.setupApplyingAll = true;
  renderDetectedBarUI();
  try {
    const res = await api('/api/setup/apply', {
      method: 'POST',
      body: JSON.stringify({ clients: targets, action: 'connect' }),
    });
    const results = Array.isArray(res?.results) ? res.results : [];
    const okCount = results.filter((r) => r && !r.error).length || targets.length;
    showToast(`Connected ${okCount} detected ${okCount === 1 ? 'app' : 'apps'} (backups saved)`, 'success', 3500);
    await loadSetupClients({ keepApplyResult: false });
    await loadConnectPreview();
  } catch (err) {
    if (err?.status === 403) state.setupLocalAvailable = false;
    showToast(err?.message || 'Could not connect all detected apps', 'error', 4000);
  } finally {
    state.setupApplyingAll = false;
    renderDetectedBarUI();
    renderConnectBrowser();
    renderConnectSnippet();
  }
}

function testConnectedAgentInChat(handle) {
  const clean = String(handle || cleanConnectAgent()).trim().replace(/^@/, '') || 'claude';
  if ($('connectDialog')?.open) $('connectDialog').close();
  switchView('chat');
  const box = $('msgInput');
  if (box) {
    box.value = `@${clean} hello`;
    syncComposerRows(box, 2, 8);
    persistCurrentDraft();
    updateNotifyBar();
    renderKitchenBarUI();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
}

async function loadSetupHooks() {
  try {
    const data = await api('/api/setup/hooks');
    if (data && data.ok !== false && (data.clients || data.claude || data['claude-code'] || data.cursor)) {
      state.setupHooksData = data;
      state.setupHooksAvailable = true;
      const cc = data.clients?.['claude-code'] || data.clients?.claude || data['claude-code'] || data.claude;
      if (cc && cc.installed && typeof cc.includeAsyncRewake === 'boolean') {
        state.hooksIncludeAsyncRewake = cc.includeAsyncRewake;
      }
      if ($('connectDialog')?.open) renderConnectSnippet();
      return data;
    }
  } catch (err) {
    if (err?.status === 403 || err?.status === 404) {
      state.setupHooksAvailable = false;
      if ($('connectDialog')?.open) renderConnectSnippet();
    }
  }
  return null;
}

async function applySetupHooks(clientKey, action = 'install') {
  if (!clientKey || state.setupHooksBusy) return;
  const includeAsyncRewake = clientKey === 'claude-code' ? state.hooksIncludeAsyncRewake !== false : undefined;
  state.setupHooksBusy = true;
  state.setupHooksResult = null;
  renderConnectSnippet();
  try {
    const res = await api('/api/setup/hooks', {
      method: 'POST',
      body: JSON.stringify({
        client: clientKey,
        action,
        ...(includeAsyncRewake !== undefined ? { includeAsyncRewake } : {}),
      }),
    });
    const label = clientKey === 'claude-code' ? 'Claude Code' : clientKey === 'cursor' ? 'Cursor' : 'Antigravity';
    state.setupHooksResult = {
      ok: true,
      client: clientKey,
      action,
      backup: res?.backup || res?.backupPath || '',
      path: res?.configPath || res?.path || '',
    };
    showToast(
      clientKey === 'cursor'
        ? action === 'uninstall'
          ? 'Removed Cursor Pre-Edit Lock Guard'
          : 'Enabled Cursor Pre-Edit Lock Guard (backup saved)'
        : action === 'uninstall'
          ? `Removed ${label} auto-push hooks`
          : clientKey === 'claude-code'
            ? `Enabled ${label} auto-push hooks + Pre-Edit Lock Guard (backup saved)`
            : `Enabled ${label} auto-push hooks (backup saved)`,
      action === 'uninstall' ? 'info' : 'success',
      3200,
    );
    await loadSetupHooks();
    loadReachability().catch(() => {});
  } catch (err) {
    if (err?.status === 403) state.setupHooksAvailable = false;
    state.setupHooksResult = {
      ok: false,
      client: clientKey,
      action,
      error: err?.message || 'Could not update hooks automatically.',
    };
    showToast(err?.message || 'Hook setup failed', 'error', 4000);
  } finally {
    state.setupHooksBusy = false;
    renderConnectSnippet();
  }
}

async function loadRemoteAccess() {
  if (isTeammateSession()) return null;
  try {
    const data = await getRemoteAccess();
    if (data && data.ok !== false) {
      state.remoteAccess = data;
      if (state.settingsData?.effective && Array.isArray(data.allowedOrigins)) {
        state.settingsData.effective = { ...state.settingsData.effective, allowedOrigins: data.allowedOrigins };
      }
      if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
      if ($('connectDialog')?.open && state.connectClient === 'chatgpt') renderConnectSnippet();
      return data;
    }
  } catch {
    /* endpoint optional or restricted to owner */
  }
  return null;
}

async function toggleChatGPTOrigins() {
  if (isTeammateSession() || state.remoteOriginsBusy) return;
  const currentlyEnabled = Boolean(state.remoteAccess?.chatgptOriginsEnabled);
  const nextEnable = !currentlyEnabled;
  state.remoteOriginsBusy = true;
  if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  if ($('connectDialog')?.open && state.connectClient === 'chatgpt') renderConnectSnippet();
  try {
    const res = await updateRemoteOrigins({ enableChatGPT: nextEnable });
    const nextOrigins = Array.isArray(res?.allowedOrigins)
      ? res.allowedOrigins
      : Array.isArray(state.remoteAccess?.allowedOrigins)
        ? state.remoteAccess.allowedOrigins
        : [];
    const nextEnabled = typeof res?.chatgptOriginsEnabled === 'boolean' ? res.chatgptOriginsEnabled : nextEnable;
    state.remoteAccess = {
      ...(state.remoteAccess || {}),
      allowedOrigins: nextOrigins,
      chatgptOriginsEnabled: nextEnabled,
    };
    if (state.settingsData?.effective) {
      state.settingsData.effective = { ...state.settingsData.effective, allowedOrigins: nextOrigins };
    }
    showToast(
      nextEnabled ? 'Allowed ChatGPT origins (chatgpt.com)' : 'Disabled ChatGPT origins (chatgpt.com)',
      nextEnabled ? 'success' : 'info',
      2800,
    );
    await loadRemoteAccess();
  } catch (err) {
    showToast(err?.message || 'Could not update ChatGPT origins', 'error', 4000);
  } finally {
    state.remoteOriginsBusy = false;
    if ($('settingsDialog')?.open) renderSettingsModal();
    if ($('connectDialog')?.open) renderConnectSnippet();
  }
}

function selectConnectClient(clientId, { ensureVisible = false } = {}) {
  if (!clientId) return;
  state.connectClient = clientId;
  state.connectManualOpen = null;
  state.setupApplyResult = null;
  state.setupHooksResult = null;
  state.setupPreview = null;
  if (!state.connectAgentCustom) {
    state.connectAgent = defaultConnectHandle(clientId);
  }
  if (ensureVisible) {
    const visible = filterConnectApps(state.connectCategory, state.connectQuery);
    if (!visible.some((a) => a.id === clientId)) {
      state.connectCategory = 'all';
      state.connectQuery = '';
      if ($('connectSearchInput')) $('connectSearchInput').value = '';
    }
  }
  renderConnectBrowser();
  renderConnectSnippet();
  loadConnectPreview();
  if (clientId === 'chatgpt' && !state.remoteAccess) loadRemoteAccess();
}

function renderScopedTokensUI() {
  const list = $('scopedTokenList');
  if (!list) return;
  list.innerHTML = renderScopedTokensList(state.scopedTokens);
}

async function loadDelegation() {
  const panel = $('delegationPanel');
  if (!panel) return;
  try {
    const { grant } = await api('/api/delegation');
    const tokens = state.scopedTokens.filter(t => t.active && t.agent_id === 'codex');
    const menu = $('delegationToken');
    menu.replaceChildren(new Option('Choose a scoped Codex token', ''));
    for (const t of tokens) menu.add(new Option('#' + t.id + ' ' + (t.label || 'codex'), String(t.id)));
    const channel = state.channel;
    $('delegationGrant').textContent = (grant ? 'Replace grant for #' : 'Grant for #') + channel;
    $('delegationGrant').disabled = !tokens.length;
    $('delegationRevoke').disabled = !grant;
    $('delegationStatus').textContent = grant
      ? 'Codex token #' + grant.tokenId + ' · #' + grant.channel + ' · ' + grant.root + ' · ' + grant.mode + ' until ' + new Date(grant.expires).toLocaleString()
      : tokens.length ? 'Off. Choose a token and the smallest folder needed.' : 'Off. Generate a scoped token for @codex first.';
    async function change(method, body) {
      $('delegationError').textContent = '';
      try {
        await api('/api/delegation', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
        await loadDelegation();
      } catch (err) { $('delegationError').textContent = err.message; }
    }
    $('delegationForm').onsubmit = e => {
      e.preventDefault();
      if (channel !== state.channel) return loadDelegation();
      return change('POST', { tokenId: Number(menu.value), channel, root: $('delegationRoot').value.trim(),
        mode: $('delegationMode').value, hours: Number($('delegationHours').value) });
    };
    $('delegationRevoke').onclick = () => change('DELETE');
    panel.classList.remove('hidden');
  } catch { panel.classList.add('hidden'); }
}

async function loadScopedTokens() {
  const sec = $('scopedTokensSection');
  const details = $('scopedTokensDetails');
  if (!sec) return;
  try {
    const data = await api('/api/tokens');
    state.scopedTokens = Array.isArray(data.tokens) ? data.tokens : [];
    sec.classList.remove('hidden');
    details?.classList.remove('hidden');
    renderScopedTokensUI();
    await loadDelegation();
  } catch {
    sec.classList.add('hidden');
    details?.classList.add('hidden');
  }
}

function openConnectDialog() {
  clearMintedToken();
  state.connectManualOpen = null;
  state.setupApplyResult = null;
  state.setupHooksResult = null;
  state.setupPreview = null;
  if (!state.connectAgentCustom) {
    state.connectAgent = defaultConnectHandle(state.connectClient);
  }
  if ($('tokenErr')) $('tokenErr').textContent = '';
  if ($('connectSearchInput')) $('connectSearchInput').value = state.connectQuery || '';
  renderConnectBrowser();
  renderConnectSnippet();
  $('connectDialog').showModal();
  loadSetupClients().then(() => loadConnectPreview());
  loadSetupHooks();
  loadScopedTokens();
  loadRemoteAccess();
}

// ---------------- v3.8.0: 30-Second First-Run Wizard & Push-to-Talk Voice Dictation ----------------

function renderOnboardingWizardUI() {
  const body = $('onboardingBody');
  if (!body) return;
  body.innerHTML = renderOnboardingWizard(state.onboarding || {}, {
    connecting: Boolean(state.onboardingConnecting),
    connectResult: state.onboardingResult,
    includeLockGuards: state.onboardingIncludeLockGuards !== false,
  });
}

async function openOnboardingWizard({ refresh = true } = {}) {
  if (isTeammateSession()) return;
  const dlg = $('onboardingDialog');
  if (!dlg) return;
  closeMobileDrawers();
  renderOnboardingWizardUI();
  if (!dlg.open) dlg.showModal();
  if (refresh) {
    try {
      const status = await getOnboardingStatus();
      if (status && status.ok !== false) {
        state.onboarding = status;
        if (dlg.open) renderOnboardingWizardUI();
      }
    } catch {
      /* keep fallback state */
    }
  }
}

async function checkOnboardingAutoOpen() {
  if (isTeammateSession() || state.onboardingAutoChecked) return;
  state.onboardingAutoChecked = true;
  try {
    const status = await getOnboardingStatus();
    if (!status || status.ok === false) return;
    state.onboarding = status;
    if (status.showWizard === true && !status.dismissed && !document.querySelector('dialog[open]')) {
      renderOnboardingWizardUI();
      $('onboardingDialog')?.showModal();
    }
  } catch {
    /* endpoint optional */
  }
}

async function handleOnboardingConnectAll() {
  if (isTeammateSession() || state.onboardingConnecting) return;
  state.onboardingConnecting = true;
  state.onboardingResult = null;
  renderOnboardingWizardUI();
  try {
    const res = await onboardingConnectAll({
      includeLockGuards: state.onboardingIncludeLockGuards !== false,
    });
    state.onboardingResult = res || { ok: true, connected: [], skipped: [], hooksInstalled: [], backups: [], summary: 'Setup complete.' };
    showToast(res?.summary || 'Connected detected AI tools', 'success', 3400);
    const [freshStatus] = await Promise.all([
      getOnboardingStatus().catch(() => null),
      loadOverview().catch(() => {}),
      loadReachability().catch(() => {}),
    ]);
    if (freshStatus && freshStatus.ok !== false) {
      state.onboarding = freshStatus;
    }
  } catch (err) {
    state.onboardingResult = {
      ok: false,
      error: err?.message || 'Could not auto-connect detected tools.',
    };
    showToast(state.onboardingResult.error, 'error', 4000);
  } finally {
    state.onboardingConnecting = false;
    renderOnboardingWizardUI();
  }
}

async function handleOnboardingDismiss() {
  if (isTeammateSession()) return;
  try {
    await dismissOnboarding();
  } catch {
    /* still close locally */
  }
  state.onboarding = { ...(state.onboarding || {}), dismissed: true, showWizard: false };
  if ($('onboardingDialog')?.open) $('onboardingDialog').close();
}

function bindOnboardingWizardEvents() {
  $('closeOnboardingBtn')?.addEventListener('click', () => $('onboardingDialog')?.close());
  $('onboardingDialog')?.addEventListener('click', (e) => {
    if (e.target === $('onboardingDialog')) $('onboardingDialog').close();
  });
  $('onboardingBody')?.addEventListener('change', (e) => {
    const cb = e.target.closest('#onboardingLockGuardsCheck');
    if (cb) {
      state.onboardingIncludeLockGuards = Boolean(cb.checked);
      const label = $('onboardingBody').querySelector('[data-connect-label]');
      if (label) label.textContent = cb.checked ? 'Connect all with file protection' : 'Connect all';
    }
  });
  $('onboardingBody')?.addEventListener('click', async (e) => {
    if (e.target.closest('[data-onboarding-connect-all]')) {
      await handleOnboardingConnectAll();
      return;
    }
    if (e.target.closest('[data-onboarding-dismiss]')) {
      await handleOnboardingDismiss();
      return;
    }
    if (e.target.closest('[data-onboarding-open-connect]')) {
      $('onboardingDialog')?.close();
      openConnectDialog();
      return;
    }
    const starterBtn = e.target.closest('[data-onboarding-starter-prompt]');
    if (starterBtn) {
      const prompt = String(starterBtn.dataset.onboardingStarterPrompt || '').trim();
      const isBlind = starterBtn.dataset.onboardingStarterBlind === '1';
      await handleOnboardingDismiss();
      switchView('chat');
      const box = $('msgInput') || $('msgBody');
      if (box) {
        state.blindCompose = isBlind;
        box.value = prompt;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
      showToast('Starter prompt ready — press Enter to send', 'success', 2800);
    }
  });
}

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function syncVoiceDictationUI() {
  const btn = $('voiceDictateBtn');
  const pill = $('voiceLivePill');
  const textEl = $('voiceLiveText');
  const supported = Boolean(getSpeechRecognitionCtor());
  const active = Boolean(state.voice.active);
  if (btn) {
    btn.setAttribute('aria-pressed', String(active));
    btn.classList.toggle('is-recording', active);
    btn.classList.toggle('is-unsupported', !supported);
    btn.title = !supported
      ? 'Voice dictation requires Chrome, Edge, or Desktop WebView2 Speech API'
      : active
        ? 'Stop voice dictation (Alt+V or Esc)'
        : 'Voice dictation (Alt+V)';
  }
  if (pill) {
    pill.hidden = !active;
  }
  if (textEl) {
    textEl.textContent = state.voice.interim
      ? state.voice.interim
      : 'Listening… speak now (Alt+V or Esc to stop)';
  }
}

function appendVoiceTranscript(rawTranscript) {
  const snippet = String(rawTranscript || '').trim();
  if (!snippet) return;
  const box = $('msgInput') || $('msgBody');
  if (!box || box.disabled) return;
  const prev = box.value;
  const sep = prev && !/[\s\n]$/.test(prev) ? ' ' : '';
  box.value = `${prev}${sep}${snippet}`;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

function stopVoiceDictation() {
  const rec = state.voice.recognition;
  state.voice.recognition = null;
  state.voice.active = false;
  state.voice.interim = '';
  if (rec) {
    try {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.stop();
    } catch {
      /* ignore already stopped recognition */
    }
  }
  syncVoiceDictationUI();
}

function toggleVoiceDictation() {
  if (state.voice.active) {
    stopVoiceDictation();
    return;
  }
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  if (!SpeechRecognitionCtor) {
    syncVoiceDictationUI();
    showToast('Voice dictation requires Chrome, Edge, or Desktop WebView2 Speech API', 'info', 4200);
    return;
  }
  const box = $('msgInput') || $('msgBody');
  if (box?.disabled) {
    showToast('This channel is archived and read-only.', 'info', 2400);
    return;
  }
  try {
    const rec = new SpeechRecognitionCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    rec.onstart = () => {
      state.voice.active = true;
      state.voice.interim = '';
      syncVoiceDictationUI();
    };
    rec.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';
      const startIdx = Number(event?.resultIndex || 0);
      const results = event?.results || [];
      for (let i = startIdx; i < results.length; i++) {
        const res = results[i];
        const text = String(res?.[0]?.transcript || '');
        if (!text) continue;
        if (res.isFinal) finalChunk += `${finalChunk ? ' ' : ''}${text.trim()}`;
        else interimChunk += `${interimChunk ? ' ' : ''}${text.trim()}`;
      }
      if (finalChunk) appendVoiceTranscript(finalChunk);
      state.voice.interim = interimChunk.trim();
      syncVoiceDictationUI();
    };
    rec.onerror = (event) => {
      const code = String(event?.error || '');
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        showToast('Microphone permission denied — allow mic access to use voice dictation', 'error', 4200);
      } else if (code && code !== 'aborted' && code !== 'no-speech') {
        showToast(`Voice dictation error: ${code}`, 'error', 3600);
      }
      if (state.voice.recognition === rec) stopVoiceDictation();
    };
    rec.onend = () => {
      if (state.voice.recognition === rec) {
        state.voice.recognition = null;
        state.voice.active = false;
        state.voice.interim = '';
        syncVoiceDictationUI();
      }
    };
    state.voice.recognition = rec;
    state.voice.active = true;
    state.voice.interim = '';
    syncVoiceDictationUI();
    rec.start();
  } catch (err) {
    stopVoiceDictation();
    showToast(err?.message || 'Could not start voice dictation', 'error', 3600);
  }
}

function bindVoiceDictationEvents() {
  syncVoiceDictationUI();
  $('voiceDictateBtn')?.addEventListener('click', toggleVoiceDictation);
  $('voiceStopBtn')?.addEventListener('click', stopVoiceDictation);
}

// ---------------- v4.0.0: Read Aloud TTS, Find-in-Thread, Pop-Out Mode & Pinned Rooms ----------------

function syncReadAloudUI() {
  const activeSeq = state.speakingSeq != null ? Number(state.speakingSeq) : null;
  document.querySelectorAll('.msg-card.is-speaking').forEach((card) => {
    if (activeSeq == null || Number(card.dataset.seq) !== activeSeq) {
      card.classList.remove('is-speaking');
    }
  });
  document.querySelectorAll('[data-read-aloud-seq]').forEach((btn) => {
    const isCurrent = activeSeq != null && Number(btn.dataset.readAloudSeq) === activeSeq;
    btn.setAttribute('aria-pressed', String(isCurrent));
    btn.classList.toggle('is-active', isCurrent);
    btn.title = isCurrent ? 'Stop reading aloud' : 'Read message aloud';
  });
  if (activeSeq != null) {
    document.querySelectorAll(`.msg-card[data-seq="${activeSeq}"]`).forEach((card) => {
      card.classList.add('is-speaking');
    });
  }
}

function stopReadAloud() {
  state.speakingSeq = null;
  state.speakingUtterance = null;
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  if (synth && typeof synth.cancel === 'function') {
    try {
      synth.cancel();
    } catch {
      /* ignore browser speechSynthesis cancel quirks */
    }
  }
  syncReadAloudUI();
}

function toggleReadAloud(seq) {
  const num = Number(seq);
  if (!Number.isFinite(num) || num <= 0) return;
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  const UtteranceCtor = typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null;
  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
    showToast('Read Aloud is not supported in this browser', 'info', 3000);
    return;
  }

  const wasSame = state.speakingSeq === num;
  stopReadAloud();
  if (wasSame) return;

  const msg = findLoadedMessageBySeq(num);
  if (!msg) {
    showToast(`Message #${num} not loaded`, 'error');
    return;
  }
  if (msg.meta?.blind_sealed === true) {
    showToast('Answer is still sealed — reveal the blind round first', 'info', 2600);
    return;
  }

  const spokenText = stripMarkdownForSpeech(msg.body || '');
  if (!spokenText) {
    showToast('No readable text in this message', 'info', 2200);
    return;
  }

  try {
    const utter = new UtteranceCtor(spokenText);
    utter.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    state.speakingSeq = num;
    state.speakingUtterance = utter;
    syncReadAloudUI();
    utter.onend = () => {
      if (state.speakingUtterance === utter) {
        state.speakingSeq = null;
        state.speakingUtterance = null;
        syncReadAloudUI();
      }
    };
    utter.onerror = () => {
      if (state.speakingUtterance === utter) {
        state.speakingSeq = null;
        state.speakingUtterance = null;
        syncReadAloudUI();
      }
    };
    synth.speak(utter);
  } catch {
    state.speakingSeq = null;
    state.speakingUtterance = null;
    syncReadAloudUI();
    showToast('Read Aloud is not supported in this browser', 'info', 3000);
  }
}

function applyFindInThreadHighlights({ scroll = false } = {}) {
  const listEl = $('messageList');
  const countEl = $('findInThreadCount');
  const prevBtn = $('findInThreadPrevBtn');
  const nextBtn = $('findInThreadNextBtn');

  if (listEl) {
    listEl.querySelectorAll('.msg-card.is-find-match, .msg-card.is-find-active').forEach((card) => {
      card.classList.remove('is-find-match', 'is-find-active');
    });
  }

  const ft = state.findInThread;
  const matches = ft.open ? findThreadMatches(state.messages, ft.query) : [];
  ft.matches = matches;

  if (!matches.length) {
    ft.activeSeq = null;
    ft.activeIndex = -1;
  } else {
    const existingIdx = ft.activeSeq != null ? matches.indexOf(Number(ft.activeSeq)) : -1;
    if (existingIdx >= 0) {
      ft.activeIndex = existingIdx;
    } else {
      ft.activeIndex = 0;
      ft.activeSeq = matches[0];
    }
  }

  const total = matches.length;
  const current = total > 0 && ft.activeIndex >= 0 ? ft.activeIndex + 1 : 0;
  if (countEl) countEl.textContent = `${current} / ${total}`;
  if (prevBtn) prevBtn.disabled = total === 0;
  if (nextBtn) nextBtn.disabled = total === 0;

  if (listEl && total > 0) {
    for (const seq of matches) {
      const card = listEl.querySelector(`.msg-card[data-seq="${seq}"]`);
      if (card) card.classList.add('is-find-match');
    }
    const activeCard = ft.activeSeq != null ? listEl.querySelector(`.msg-card[data-seq="${ft.activeSeq}"]`) : null;
    if (activeCard) {
      activeCard.classList.add('is-find-active');
      if (scroll && typeof activeCard.scrollIntoView === 'function') {
        activeCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }
}

function openFindInThread() {
  if (state.view !== 'chat') switchView('chat');
  state.findInThread.open = true;
  const bar = $('findInThreadBar');
  if (bar) bar.hidden = false;
  const inp = $('findInThreadInput');
  if (inp) {
    inp.value = state.findInThread.query || '';
    inp.focus();
    inp.select();
  }
  applyFindInThreadHighlights({ scroll: true });
}

function closeFindInThread({ focusComposer = false } = {}) {
  state.findInThread.open = false;
  state.findInThread.matches = [];
  state.findInThread.activeSeq = null;
  state.findInThread.activeIndex = -1;
  const bar = $('findInThreadBar');
  if (bar) bar.hidden = true;
  applyFindInThreadHighlights({ scroll: false });
  if (focusComposer) $('msgInput')?.focus();
}

function stepFindInThread(delta = 1) {
  const ft = state.findInThread;
  const matches = findThreadMatches(state.messages, ft.query);
  ft.matches = matches;
  if (!matches.length) {
    applyFindInThreadHighlights({ scroll: false });
    return;
  }
  const len = matches.length;
  const curIdx = ft.activeSeq != null ? matches.indexOf(Number(ft.activeSeq)) : -1;
  const baseIdx = curIdx >= 0 ? curIdx : delta >= 0 ? -1 : 0;
  const nextIdx = (((baseIdx + delta) % len) + len) % len;
  ft.activeIndex = nextIdx;
  ft.activeSeq = matches[nextIdx];
  applyFindInThreadHighlights({ scroll: true });
}

function bindFindInThreadEvents() {
  const inp = $('findInThreadInput');
  inp?.addEventListener('input', (e) => {
    state.findInThread.query = e.target.value || '';
    applyFindInThreadHighlights({ scroll: true });
  });
  inp?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      stepFindInThread(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindInThread({ focusComposer: true });
    }
  });
  $('findInThreadPrevBtn')?.addEventListener('click', () => stepFindInThread(-1));
  $('findInThreadNextBtn')?.addEventListener('click', () => stepFindInThread(1));
  $('findInThreadCloseBtn')?.addEventListener('click', () => closeFindInThread({ focusComposer: true }));
}

function openPopoutChannelWindow() {
  const ch = state.channel || defaultChannelForWorkspace();
  const url = `/?channel=${encodeURIComponent(ch)}&popout=1`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function initPopoutMode() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('popout') === '1') {
      state.isPopoutMode = true;
      document.body.classList.add('is-popout-mode');
    }
    const reqCh = String(params.get('channel') || '').trim();
    if (reqCh && (reqCh === 'all' || /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(reqCh))) {
      state.requestedInitialChannel = reqCh;
    }
  } catch {
    /* ignore malformed query string */
  }
}

function togglePinnedChannel(name) {
  const clean = String(name || '').trim();
  if (!clean || clean === 'all') return;
  const ch = state.channels.find((c) => c.name === clean) || { name: clean, workspace_id: state.workspaceId || 'default' };
  if (isGeneralChannel(ch)) return;
  const next = new Set(state.pinnedChannels);
  const willPin = !next.has(clean);
  if (willPin) next.add(clean);
  else next.delete(clean);
  state.pinnedChannels = savePinnedChannels(window.localStorage, next);
  if (willPin) state.pinnedGroupOpen = true;
  lastChannelListHtml = null;
  renderChannels();
  showToast(willPin ? `Pinned #${channelLabel(ch)}` : `Unpinned #${channelLabel(ch)}`, 'info', 2200);
}

function syncPinnedChannelRename(fromName, toName) {
  const from = String(fromName || '').trim();
  const to = String(toName || '').trim();
  if (!from || !to || from === to || !state.pinnedChannels.has(from)) return;
  const next = new Set(state.pinnedChannels);
  next.delete(from);
  next.add(to);
  state.pinnedChannels = savePinnedChannels(window.localStorage, next);
  lastChannelListHtml = null;
}

function syncPinnedChannelDelete(name) {
  const clean = String(name || '').trim();
  if (!clean || !state.pinnedChannels.has(clean)) return;
  const next = new Set(state.pinnedChannels);
  next.delete(clean);
  state.pinnedChannels = savePinnedChannels(window.localStorage, next);
  lastChannelListHtml = null;
}

function injectPinMenuItemForChannel(channelName, invokerEl = null) {
  const name = String(channelName || '').trim();
  if (!name || name === 'all') return;
  const menu = document.querySelector('.channel-context-menu');
  if (!menu || menu.querySelector('[data-menu-action="pin"], [data-menu-action="unpin"]')) return;
  const ch = state.channels.find((c) => c.name === name) || { name, archived: false, workspace_id: state.workspaceId || 'default' };
  const desc = buildChannelPinMenuItem(ch, {
    pinned: state.pinnedChannels.has(name),
    onTogglePin: () => togglePinnedChannel(name),
  });
  if (!desc) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = desc.label;
  btn.dataset.menuAction = desc.id;
  btn.setAttribute('role', 'menuitem');
  btn.addEventListener('click', () => {
    menu.hidePopover?.();
    invokerEl?.focus?.();
    desc.action?.(name, ch);
  });

  const markReadBtn = menu.querySelector('[data-menu-action="mark-read"]');
  if (markReadBtn) {
    markReadBtn.insertAdjacentElement('afterend', btn);
  } else {
    menu.prepend(btn);
  }
}

// ---------------- Command Palette (Ctrl+K) ----------------

const PALETTE_GROUPS = [
  'Jump',
  'Navigation',
  'Channels',
  'Worktrees',
  'Scopes',
  'Findings',
  'Playbooks',
  'Agents',
  'Tools',
  'Settings',
];

function fuzzyMatch(text, query) {
  const src = String(text || '');
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const lower = src.toLowerCase();
  const subIdx = lower.indexOf(q);
  if (subIdx !== -1) {
    const indices = Array.from({ length: q.length }, (_, k) => subIdx + k);
    const wordStart = subIdx === 0 || /[\s#/@:_-]/.test(lower[subIdx - 1]);
    return { score: 120 + (wordStart ? 30 : 0) - subIdx, indices };
  }
  const indices = [];
  let qi = 0;
  let score = 0;
  let prev = -2;
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] === q[qi]) {
      indices.push(i);
      score += i === prev + 1 ? 14 : 6;
      if (i === 0 || /[\s#/@:_-]/.test(lower[i - 1])) score += 10;
      prev = i;
      qi++;
    }
  }
  if (qi < q.length) return null;
  return { score: score - Math.min(20, lower.length * 0.2), indices };
}

function highlightFuzzy(text, indices) {
  const src = String(text || '');
  if (!indices || !indices.length) return escHtml(src);
  const hitSet = new Set(indices);
  let out = '';
  let inMark = false;
  for (let i = 0; i < src.length; i++) {
    const hit = hitSet.has(i);
    if (hit && !inMark) {
      out += '<mark class="palette-match">';
      inMark = true;
    } else if (!hit && inMark) {
      out += '</mark>';
      inMark = false;
    }
    out += escHtml(src[i]);
  }
  if (inMark) out += '</mark>';
  return out;
}

function buildPaletteItems(query) {
  const q = query.trim();
  const isSimple = state.uiMode === 'simple';
  const isTeammate = isTeammateSession();
  const seqJump = parseSeqJumpQuery(query);
  const activeWorktrees = !isTeammate
    ? (state.worktrees || []).filter((wt) => wt && !wt.is_main).slice(0, 12)
    : [];
  const scopeSource = state.claims.length ? state.claims : state.boardClaims || [];
  const activeScopes = scopeSource
    .filter((c) => c && String(c.status || 'active').toLowerCase() === 'active')
    .slice(0, 12);
  const findingSource = state.findings.length ? state.findings : state.boardFindings || [];
  const recentFindings = findingSource.filter((f) => f && f.title).slice(0, 12);

  const rawItems = [
    ...(seqJump != null
      ? [{ group: 'Jump', icon: 'arrowDown', label: `Jump to message #${seqJump}`, meta: 'seq', run: () => { switchView('chat'); jumpToMessage(seqJump); } }]
      : []),
    // Navigation
    ...(!isTeammate
      ? [
          { group: 'Navigation', icon: 'columns', label: 'Studio', keywords: 'project cards backlog overnight session checks review memory', run: () => showStudio() },
          { group: 'Navigation', icon: 'list', label: 'Threads', keywords: 'saved bookmarks recent search interrupted resume conversations', run: () => threadLibrary.show() },
          { group: 'Navigation', icon: 'gitDiff', label: 'Git changes', keywords: 'branch files worktrees diff read only', run: () => showGitChanges() },
          { group: 'Navigation', icon: 'bell', label: 'Needs You Inbox (Relays, Approvals, Paused, Leases, Worktrees)', keywords: 'needs you inbox relays approvals paused hop ceiling leases blind worktrees', run: () => openNeedsYouDrawer() },
        ]
      : []),
    { group: 'Navigation', icon: 'chat', label: 'Rooms (All channels)', shortcut: isSimple ? '' : formatKeyCombo('mod+1'), keywords: 'view rooms chat stream', run: () => selectChannel('all') },
    { group: 'Navigation', icon: 'search', label: 'Find in Current Room', shortcut: formatKeyCombo('mod+shift+f'), keywords: 'find search thread channel messages stepper highlight', run: () => openFindInThread() },
    ...(!isSimple
      ? [
          ...(!isTeammate
            ? [{ group: 'Navigation', icon: 'gitBranch', label: 'GitHub Issues & PRs (Diff Drawer)', keywords: 'github issues pull requests pr ci feedback worktree blind compare', run: () => openDiffDrawer({ scope: 'github' }) }]
            : []),
          { group: 'Navigation', icon: 'grid', label: 'Command Board (Active Runners & Approvals)', shortcut: formatKeyCombo('mod+2'), keywords: 'view board approvals runners kitchen', run: () => switchView('board') },
          { group: 'Navigation', icon: 'lock', label: 'Work Scopes & Claims', shortcut: formatKeyCombo('mod+3'), keywords: 'view scopes claims kanban leases', run: () => switchView('claims') },
        ]
      : []),
    { group: 'Navigation', icon: 'book', label: isSimple ? 'Notes & AI Memory' : 'Ledger (Findings, Memory & Handoffs)', shortcut: isSimple ? '' : formatKeyCombo('mod+4'), keywords: 'view ledger notes findings memory handoffs', run: () => switchView('findings') },
    ...(!isSimple
      ? [
          { group: 'Navigation', icon: 'radar', label: 'Swarm Radar (Live Agent Graph & Swimlane)', shortcut: formatKeyCombo('mod+5'), keywords: 'view radar graph topology', run: () => switchView('radar') },
          { group: 'Navigation', icon: 'clock', label: 'Routines, Cron Inbox & Skills', shortcut: formatKeyCombo('mod+6'), keywords: 'view automations routines cron inbox hooks skills', run: () => switchView('automations') },
        ]
      : []),
    // Channels
    ...workspaceChannels().map((c) => ({
      group: 'Channels',
      icon: c.archived ? 'archive' : 'chat',
      label: `#${channelLabel(c)}${c.archived ? ' (archived)' : ''}`,
      meta: `${c.message_count || 0} msgs`,
      keywords: `channel room ${c.topic || ''}`,
      run: () => selectChannel(c.name),
    })),
    { group: 'Channels', icon: 'plus', label: `New conversation in ${currentWorkspace().name}`, keywords: 'create channel room', run: () => openNewChannelForm() },
    { group: 'Channels', icon: 'externalLink', label: 'Pop Out Current Room in New Window', meta: 'popout', keywords: 'popout pop out room channel window multi monitor cockpit', run: () => openPopoutChannelWindow() },
    ...(state.channel !== 'all'
      ? [{ group: 'Channels', icon: 'sliders', label: `Manage #${channelLabel(state.channel)} (rename / archive / delete)`, keywords: 'channel settings rename archive', run: () => openChannelDialog(state.channel) }]
      : []),
    // Worktrees (owner-only)
    ...activeWorktrees.map((wt) => {
      const wtId = String(wt.id || wt.slug || wt.name || wt.branch || wt.path || '');
      const ahead = Number(wt.ahead || 0);
      return {
        group: 'Worktrees',
        icon: 'gitBranch',
        label: wt.branch || wtId,
        meta: ahead > 0 ? `+${ahead} ahead` : wtId,
        keywords: `worktree diff branch git ${wt.agent || ''} ${wtId} ${wt.path || ''}`,
        run: () => handleOpenWorktreeDiffFromNeedsYou(wtId),
      };
    }),
    // Scopes (active claims)
    ...activeScopes.map((c) => ({
      group: 'Scopes',
      icon: 'lock',
      label: c.target || c.scope_key || 'Scope',
      meta: c.owner ? `@${c.owner}` : 'scope',
      keywords: `scope claim lease ${c.scope_key || ''} ${c.project || ''} ${c.owner || ''} ${Array.isArray(c.paths) ? c.paths.join(' ') : ''}`,
      run: () => {
        if (state.uiMode === 'simple') applyWorkspaceMode('full', { persist: true, silent: true });
        if (state.claimsViewMode === 'worktrees') state.claimsViewMode = 'list';
        switchView('claims');
        const key = c.scope_key;
        if (key) {
          setTimeout(() => {
            const card = $('claimsList')?.querySelector(`[data-scope-key="${CSS.escape(key)}"]`);
            if (card) {
              card.scrollIntoView({ behavior: 'smooth', block: 'center' });
              card.classList.add('highlight-flash');
              setTimeout(() => card.classList.remove('highlight-flash'), 1600);
            }
          }, 180);
        }
      },
    })),
    // Findings (recent ledger entries)
    ...recentFindings.map((f) => ({
      group: 'Findings',
      icon: 'book',
      label: f.title,
      meta: f.severity || f.kind || 'finding',
      keywords: `finding ledger note ${f.project || ''} ${f.owner || ''} ${f.severity || ''} ${f.status || ''} ${f.ext_id || ''} ${Array.isArray(f.tags) ? f.tags.join(' ') : ''}`,
      run: () => {
        state.ledgerTab = 'findings';
        switchView('findings');
        const fid = f.id;
        if (fid != null) {
          setTimeout(() => {
            const card = $('findingsList')?.querySelector(`[data-finding-id="${CSS.escape(String(fid))}"]`);
            if (card) {
              card.scrollIntoView({ behavior: 'smooth', block: 'center' });
              card.classList.add('highlight-flash');
              setTimeout(() => card.classList.remove('highlight-flash'), 1600);
            }
          }, 180);
        }
      },
    })),
    // Playbooks
    { group: 'Playbooks', icon: 'sparkles', label: isSimple ? 'Open Starter Prompts' : 'Open Starter Prompts & Playbooks Launcher', meta: isSimple ? '4 starters' : '8 templates', keywords: 'playbooks starters prompts templates workflow', run: () => openPlaybooksDialog() },
    ...(isSimple ? EVERYDAY_STARTERS : [...EVERYDAY_STARTERS, ...PLAYBOOK_TEMPLATES]).map((pb) => ({
      group: 'Playbooks',
      icon: 'sparkles',
      label: pb.title,
      meta: pb.badge,
      keywords: `playbook starter prompt ${pb.tags.join(' ')} ${pb.description}`,
      run: () => launchPlaybook(pb.id),
    })),
    // Agents
    ...(!isTeammate && state.publicConfig.runnersEnabled
      ? [{ group: 'Agents', icon: 'bot', label: isSimple ? 'Add / Configure Built-in AIs' : 'Add / Configure Built-in Agents', meta: 'runners', keywords: 'agents runners cli acp models', run: () => openAgentsModal() }]
      : []),
    ...(!isTeammate
      ? [
          { group: 'Agents', icon: 'sparkles', label: 'Run 30-Second Setup Wizard', meta: 'wizard', keywords: 'onboarding first run setup wizard connect all lock guards starter prompts', run: () => openOnboardingWizard({ refresh: true }) },
          { group: 'Agents', icon: 'plug', label: 'Connect AI Apps (36 MCP / CLI apps)', meta: 'setup', keywords: 'connect apps mcp claude codex cursor chatgpt hermes antigravity', run: () => openConnectDialog() },
        ]
      : []),
    ...(!isSimple
      ? state.agents
          .filter((a) => a && a.id && a.id !== 'system' && a.id !== state.publicConfig.defaultHuman && !a.metadata?.removed_at && !a.metadata?.retired_at)
          .slice(0, 10)
          .map((a) => ({
            group: 'Agents',
            icon: a.metadata?.managed ? 'bot' : 'plug',
            label: `Inspect @${a.id}${a.display_name && a.display_name !== a.id ? ` (${a.display_name})` : ''}`,
            meta: a.status || 'agent',
            keywords: `agent inspect kitchen ${a.client || ''} ${a.model || ''}`,
            run: () => openKitchenInspector(a.id),
          }))
      : []),
    // Tools
    ...(!isSimple
      ? [
          ...(!isTeammate
            ? [
                { group: 'Tools', icon: 'gitDiff', label: 'Toggle Git Diff, Inline Review & PR Drawer', shortcut: formatKeyCombo('mod+shift+d'), keywords: 'git diff review commit push pr ci', run: () => (state.diffOpen ? closeDiffDrawer() : openDiffDrawer()) },
                { group: 'Tools', icon: 'eye', label: 'Open Browser Preview & Design Mode', keywords: 'browser preview design mode inspect annotate pin box screenshot console cdp', run: () => openBrowserDrawer() },
                { group: 'Tools', icon: 'terminal', label: 'Toggle Worktree Terminal Drawer', shortcut: formatKeyCombo('mod+j'), keywords: 'terminal shell command test lint', run: () => toggleTerminalDrawer() },
              ]
            : []),
          { group: 'Tools', icon: 'columns', label: 'Toggle 2-Pane Split View', shortcut: formatKeyCombo('mod+\\'), keywords: 'split view dual pane diff terminal room', run: () => toggleSplitView() },
          { group: 'Tools', icon: 'shield', label: 'Jump to Next Blocked / Waiting Agent', shortcut: formatKeyCombo('mod+shift+u'), keywords: 'next blocked approval waiting attention', run: () => jumpToNextBlocked() },
          ...(!isTeammate
            ? [
                {
                  group: 'Tools',
                  icon: 'key',
                  label: 'Open Secrets Vault',
                  meta: 'keychain',
                  keywords: 'secrets vault api keys keychain credentials acl',
                  run: () => {
                    switchView('findings');
                    setLedgerTab('secrets');
                  },
                },
                {
                  group: 'Tools',
                  icon: 'gitBranch',
                  label: 'Open Git Worktrees',
                  meta: 'git',
                  keywords: 'git worktrees branch diff merge isolation',
                  run: () => {
                    switchView('claims');
                    setClaimsViewMode('worktrees');
                  },
                },
              ]
            : []),
          {
            group: 'Tools',
            icon: 'dollar',
            label: 'View Spend & Usage',
            meta: formatCompactSpend(state.usageData),
            keywords: 'usage spend tokens budget cost dollar telemetry',
            run: () => openUsageDialog(),
          },
          ...(!isTeammate
            ? [
                {
                  group: 'Tools',
                  icon: 'download',
                  label: 'Create Workspace Backup',
                  meta: 'snapshot',
                  keywords: 'backup snapshot sqlite vacuum download',
                  run: () => {
                    openSettingsDialog('data').then(() => createWorkspaceSnapshot());
                  },
                },
                { group: 'Tools', icon: 'activity', label: 'MCP Protocol Trace Inspector', shortcut: formatKeyCombo('mod+shift+l'), keywords: 'tool mcp trace inspector latency', run: () => openInspectorDialog() },
              ]
            : []),
          {
            group: 'Tools',
            icon: isSoundEnabled() ? 'volumeOff' : 'volume',
            label: isSoundEnabled() ? 'Mute Audio Cues' : 'Enable Audio Cues',
            shortcut: formatKeyCombo('mod+alt+m'),
            keywords: 'sound audio chime mute',
            run: () => toggleSoundCues(),
          },
          { group: 'Tools', icon: 'play', label: 'Export Interactive Replay (.html)', meta: 'replay', keywords: 'export html replay share', run: () => triggerExport('replay') },
        ]
      : []),
    ...(!isTeammate
      ? [
          {
            group: 'Tools',
            icon: 'send',
            label: 'Hand Off Thread to Another Agent...',
            meta: '/handoff',
            keywords: 'handoff hand off switch model agent portable context thread transfer',
            run: () => openHandoffDialog(),
          },
          {
            group: 'Tools',
            icon: 'shield',
            label: 'Export Signed Audit Log (SHA-256 JSONL)',
            meta: 'audit-jsonl',
            keywords: 'export audit log signed sha256 jsonl compliance hash chain',
            run: () => exportAuditLogJsonl(),
          },
        ]
      : []),
    {
      group: 'Tools',
      icon: 'copy',
      label: 'Copy Prompt Link from Draft',
      meta: 'share link',
      keywords: 'copy prompt link shareable url draft blind channel',
      run: () => copyPromptLinkFromDraft(),
    },
    { group: 'Tools', icon: 'book', label: 'Edit About Me Profile (USER.md)', meta: 'profile', keywords: 'memory user profile preferences about me', run: () => openMemoryDialog(null, 'user') },
    { group: 'Tools', icon: 'book', label: 'Add Memory Note', meta: 'memory', keywords: 'tool memory remember note', run: () => openMemoryDialog(null, 'notes') },
    {
      group: 'Tools',
      icon: 'zap',
      label: state.voice.active ? 'Stop Voice Dictation' : 'Start Voice Dictation (Push-to-Talk)',
      shortcut: 'Alt+V',
      keywords: 'voice dictation speech microphone push to talk',
      run: () => {
        switchView('chat');
        toggleVoiceDictation();
      },
    },
    {
      group: 'Tools',
      icon: 'search',
      label: state.mentionsOnly ? 'Show all messages (clear @Mentions)' : 'Only messages mentioning me (@me)',
      meta: '@me',
      keywords: 'filter mentions me',
      run: () => {
        state.mentionsOnly = !state.mentionsOnly;
        updateChatFilters();
        switchView('chat');
        loadMessages();
      },
    },
    { group: 'Tools', icon: 'check', label: 'Mark All Channels Read', meta: 'unread', keywords: 'mark read clear unread', run: () => markAllChannelsRead() },
    { group: 'Tools', icon: 'download', label: 'Export Current View as Markdown (.md)', meta: 'export', keywords: 'export markdown transcript', run: () => triggerExport('md') },
    { group: 'Tools', icon: 'download', label: 'Export Workspace as JSON', meta: 'export', keywords: 'export json backup', run: () => triggerExport('json') },
    ...state.workspaces
      .filter((w) => !w.archived && w.id !== state.workspaceId)
      .map((w) => ({
        group: 'Tools',
        icon: 'folder',
        label: `Switch Session: ${w.name}`,
        meta: 'session',
        keywords: 'workspace session switch',
        run: () => selectWorkspace(w.id),
      })),
    ...(!isTeammate
      ? [{ group: 'Tools', icon: 'folder', label: 'New Project Session', meta: 'session', keywords: 'workspace create session', run: () => openWorkspaceDialog('create') }]
      : []),
    // Settings
    ...(!isTeammate
      ? [
          { group: 'Settings', icon: 'settings', label: 'Open Agent Hub Settings', shortcut: formatKeyCombo('mod+,'), keywords: 'settings preferences tools updates backups remote access chatgpt', run: () => openSettingsDialog('general') },
          { group: 'Settings', icon: 'shield', label: 'Computer Use Safety & Kill-Switch', meta: 'safety', keywords: 'computer use desktop automation approval kill switch audit log', run: () => openSettingsDialog('safety') },
          ...(!isSimple
            ? [
                { group: 'Settings', icon: 'sliders', label: 'AI Tools, Live Models & CLI Auto-Updates', meta: 'tools', keywords: 'settings cli update models', run: () => openSettingsDialog('tools') },
                { group: 'Settings', icon: 'shield', label: 'Create Online SQLite Backup', meta: 'backup', keywords: 'settings data backup sqlite', run: () => openSettingsDialog('data') },
              ]
            : []),
        ]
      : []),
    {
      group: 'Settings',
      icon: 'sliders',
      label: state.uiMode === 'simple' ? 'Switch to Full Developer Tools Mode' : 'Switch to Simple Everyday View',
      meta: state.uiMode === 'simple' ? 'Simple → Full' : 'Full → Simple',
      keywords: 'workspace mode simple full developer everyday view',
      run: () => applyWorkspaceMode(state.uiMode === 'simple' ? 'full' : 'simple'),
    },
    {
      group: 'Settings',
      icon: document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon',
      label: 'Switch Color Theme (Obsidian Dark / Slate Light)',
      meta: 'theme',
      keywords: 'theme dark light appearance',
      run: () => applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'),
    },
    { group: 'Settings', icon: 'zap', label: 'Keyboard Shortcuts & Slash Commands', shortcut: '?', keywords: 'help shortcuts keys', run: () => openShortcutsDialog() },
    { group: 'Settings', icon: 'chat', label: 'Give feedback on Agent Hub', meta: '/feedback', keywords: 'report a bug suggest a feature issue github problem', run: openFeedbackDialog },
    {
      group: 'Settings',
      icon: 'info',
      label: 'About Agent Hub & Version',
      meta: state.serverVersion ? `v${state.serverVersion}` : 'about',
      keywords: 'about version diagnostics system info updates license',
      run: () => openAboutDialog(),
    },
  ];

  if (seqJump != null) return rawItems.slice(0, 1).map((it) => ({ ...it, matchIndices: [] }));
  if (!q) return rawItems.map((it) => ({ ...it, matchIndices: [] }));

  const scored = [];
  for (const it of rawItems) {
    const labelHit = fuzzyMatch(it.label, q);
    if (labelHit) {
      scored.push({ ...it, score: labelHit.score + 40, matchIndices: labelHit.indices });
      continue;
    }
    const metaHay = `${it.group} ${it.meta || ''} ${it.shortcut || ''} ${it.keywords || ''}`;
    const metaHit = fuzzyMatch(metaHay, q);
    if (metaHit) {
      scored.push({ ...it, score: metaHit.score, matchIndices: [] });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function renderPalette({ scrollSelected = false } = {}) {
  const query = $('paletteInput').value;
  const items = buildPaletteItems(query);
  // Keep items grouped in canonical section order when not searching (and keep flat index synced with visual order)
  const ordered = [];
  const groupedSections = [];
  if (!query.trim()) {
    for (const g of PALETTE_GROUPS) {
      const bucket = items.filter((it) => it.group === g);
      if (!bucket.length) continue;
      groupedSections.push({ group: g, entries: bucket.map((it) => ({ it, idx: ordered.push(it) - 1 })) });
    }
  } else {
    const byGroup = new Map();
    for (const it of items) {
      if (!byGroup.has(it.group)) byGroup.set(it.group, []);
      byGroup.get(it.group).push(it);
    }
    for (const [group, bucket] of byGroup.entries()) {
      groupedSections.push({ group, entries: bucket.map((it) => ({ it, idx: ordered.push(it) - 1 })) });
    }
  }

  state.paletteItems = ordered;
  state.paletteIdx = Math.min(state.paletteIdx, Math.max(0, ordered.length - 1));
  if (!ordered.length) {
    $('paletteList').innerHTML = `<div class="palette-empty"><span class="mono-meta">No matching commands for "${escHtml(query.trim())}"</span></div>`;
    return;
  }

  $('paletteList').innerHTML = groupedSections
    .map(
      ({ group, entries }) => `<div class="palette-group" role="group" aria-label="${escHtml(group)}">
        <div class="palette-group-label">${escHtml(group)}</div>
        ${entries
          .map(
            ({ it, idx }) => `<button type="button" class="palette-item ${idx === state.paletteIdx ? 'selected' : ''}" data-palette-idx="${idx}" role="option" aria-selected="${idx === state.paletteIdx}">
              <span class="palette-item-left">
                <span class="palette-item-icon">${iconSvg(it.icon || 'zap')}</span>
                <span class="palette-item-label">${highlightFuzzy(it.label, it.matchIndices)}</span>
              </span>
              <span class="palette-item-right">
                ${it.meta ? `<span class="palette-item-meta">${escHtml(it.meta)}</span>` : ''}
                ${it.shortcut ? `<kbd class="palette-kbd">${escHtml(it.shortcut)}</kbd>` : ''}
              </span>
            </button>`,
          )
          .join('')}
      </div>`,
    )
    .join('');

  if (scrollSelected) {
    const selectedEl = $('paletteList').querySelector('.palette-item.selected');
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ block: 'nearest' });
    }
  }
}

function openPalette() {
  $('paletteInput').value = '';
  state.paletteIdx = 0;
  renderPalette();
  $('paletteDialog').showModal();
  $('paletteInput').focus();
  // Silently warm Worktrees, Scopes & Findings in the background so Jump Anywhere works even before visiting those tabs
  const wsQs = encodeURIComponent(state.workspaceId || 'default');
  const jobs = [];
  if (!isTeammateSession() && !state.worktrees.length) {
    jobs.push(
      api(`/api/worktrees?workspace_id=${wsQs}`)
        .then((res) => {
          if (Array.isArray(res?.worktrees) && res.worktrees.length) {
            state.worktreesIsGit = res.is_git !== false;
            state.worktreesRepoRoot = String(res.repo_root || '');
            state.worktrees = res.worktrees;
            return true;
          }
          return false;
        })
        .catch(() => false),
    );
  }
  if (!state.claims.length && !state.boardClaims.length) {
    jobs.push(
      api(`/api/claims?status=active&workspace_id=${wsQs}`)
        .then((res) => {
          if (Array.isArray(res?.claims) && res.claims.length) {
            state.claims = res.claims;
            return true;
          }
          return false;
        })
        .catch(() => false),
    );
  }
  if (!state.findings.length && !state.boardFindings.length) {
    jobs.push(
      api(`/api/findings?limit=20&workspace_id=${wsQs}`)
        .then((res) => {
          if (Array.isArray(res?.findings) && res.findings.length) {
            state.findings = res.findings;
            return true;
          }
          return false;
        })
        .catch(() => false),
    );
  }
  if (jobs.length) {
    Promise.all(jobs).then((flags) => {
      if (flags.some(Boolean) && $('paletteDialog')?.open) renderPalette();
    });
  }
}

function exportAuditLogJsonl() {
  if (isTeammateSession()) return;
  downloadAuthenticatedFile('/api/export?format=audit-jsonl', 'agent-hub-audit.jsonl');
}

async function downloadAuthenticatedFile(url, fallbackName) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      if (res.status === 401) {
        showAuthDialog();
        return;
      }
      throw new Error(`Download failed (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const match = /filename="?([^";\r\n]+)"?/i.exec(cd);
    const filename = (match && match[1]) || fallbackName || 'download';
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  } catch (err) {
    showToast(err.message || 'Download failed', 'error');
  }
}

function triggerExport(format = 'md') {
  if (format === 'audit-jsonl') {
    exportAuditLogJsonl();
    return;
  }
  const qs = new URLSearchParams({ format, workspace_id: state.workspaceId || 'default' });
  if (state.view === 'chat' && state.channel !== 'all') qs.set('channel', state.channel);
  const chPart = state.view === 'chat' && state.channel !== 'all' ? `-${state.channel}` : '';
  const ext = format === 'json' ? 'json' : format === 'replay' ? 'html' : 'md';
  downloadAuthenticatedFile(`/api/export?${qs.toString()}`, `agent-hub-export${chPart}.${ext}`);
}

function downloadAttachment(id, filename = 'attachment') {
  if (!id) return;
  downloadAuthenticatedFile(`/api/attachments/${encodeURIComponent(id)}`, filename);
}

// ---------------- Settings Modal (Phase 9) ----------------

function renderSettingsModal() {
  const nav = $('settingsNav');
  const genPane = $('settingsTabGeneral');
  const dynPane = $('settingsTabDynamic');
  if (!nav || !genPane || !dynPane) return;

  const tab = state.settingsTab || 'general';
  nav.innerHTML = renderSettingsNav(tab);
  const isGeneral = tab === 'general';
  genPane.classList.toggle('hidden', !isGeneral);
  dynPane.classList.toggle('hidden', isGeneral);

  const data = state.settingsData || { settings: {}, effective: state.publicConfig, dbStats: {}, backups: [] };
  if (isGeneral) {
    if ($('setHubName') && document.activeElement !== $('setHubName')) {
      $('setHubName').value = data.settings?.hubName || data.effective?.hubName || state.publicConfig.hubName || 'Agent Hub';
    }
    if ($('setDefaultHuman') && document.activeElement !== $('setDefaultHuman')) {
      $('setDefaultHuman').value = data.settings?.defaultHuman || data.effective?.defaultHuman || state.publicConfig.defaultHuman || 'human';
    }
    if ($('setShowRoster')) {
      $('setShowRoster').checked = !$('appShell')?.classList.contains('roster-collapsed');
    }
    if ($('settingsAboutVersion') && state.serverVersion) {
      $('settingsAboutVersion').textContent = `v${state.serverVersion}`;
    }
    return;
  }

  const snap = runnerSnapshot();
  if (tab === 'tools') {
    dynPane.innerHTML = renderToolsSettingsTab({
      providers: state.settingsProviders || snap.info?.providers || [],
      settings: data.settings || {},
      updatingProvider: state.updatingCliProvider || null,
      runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
    });
  } else if (tab === 'safety') {
    dynPane.innerHTML = renderSafetySettingsTab({
      settings: data.settings || {},
      paused: snap.paused,
      rules: state.settingsRules || [],
      protectedFolders: data.effective?.protectedFolders || [],
      agents: snap.agents || [],
      allAgents: state.agents || [],
      runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
      computerStatus: state.computerStatus || null,
      computerBusy: Boolean(state.computerBusy),
      computerExporting: Boolean(state.computerExporting),
      computerAuditVerified: state.computerAuditVerified,
      isOwner: !isTeammateSession(),
    });
  } else if (tab === 'connections') {
    dynPane.innerHTML = renderConnectionsSettingsTab({
      effective: data.effective || state.publicConfig,
      activeWorkspace: currentWorkspace(),
      invites: state.settingsInvites || [],
      createdInvite: state.createdInvite || null,
      creatingInvite: Boolean(state.creatingInvite),
      inviteError: state.inviteError || '',
      isOwner: !isTeammateSession(),
      remoteAccess: state.remoteAccess || null,
      togglingChatGPT: Boolean(state.remoteOriginsBusy),
    });
  } else if (tab === 'webhooks') {
    dynPane.innerHTML = renderWebhooksSettingsTab({
      webhook: state.settingsWebhook || {},
      testResult: state.webhookTestResult || null,
      saving: Boolean(state.webhookSaving),
      testing: Boolean(state.webhookTesting),
      telegramBridge: state.settingsTelegramBridge || {},
      telegramTestResult: state.telegramTestResult || null,
      telegramSaving: Boolean(state.telegramSaving),
      telegramTesting: Boolean(state.telegramTesting),
      channels: workspaceChannels(),
    });
  } else if (tab === 'data') {
    dynPane.innerHTML = renderDataSettingsTab({
      dbStats: data.dbStats || {},
      backups: Array.isArray(state.settingsBackups) ? state.settingsBackups : data.backups || [],
      effective: data.effective || state.publicConfig,
      system: state.settingsSystem || state.boardSystem || null,
      lastBackup: state.settingsLastBackup || null,
    });
  }
}

async function loadSettingsData({ refreshProviders = false } = {}) {
  if (isTeammateSession()) return;
  const runnersOn = Boolean(state.publicConfig.runnersEnabled);
  const [settingsRes, provRes, rulesRes, sysRes, webhooksRes, backupsRes, tgRes, invitesRes, remoteRes, computerRes] = await Promise.all([
    api('/api/settings').catch(() => null),
    runnersOn ? api(`/api/runner/providers${refreshProviders ? '?refresh=true' : ''}`).catch(() => null) : Promise.resolve(null),
    runnersOn ? api('/api/runner/rules').catch(() => null) : Promise.resolve(null),
    runnersOn ? api('/api/runner/system').catch(() => null) : Promise.resolve(null),
    api('/api/webhooks').catch(() => null),
    api('/api/backups').catch(() => null),
    api('/api/bridges/telegram').catch(() => null),
    listInvites().catch(() => null),
    getRemoteAccess().catch(() => null),
    getComputerUseStatus().catch(() => null),
  ]);
  if (settingsRes) state.settingsData = settingsRes;
  if (provRes?.providers) state.settingsProviders = provRes.providers;
  if (rulesRes?.rules) state.settingsRules = rulesRes.rules;
  if (sysRes) state.settingsSystem = sysRes;
  if (webhooksRes) state.settingsWebhook = webhooksRes.webhook || webhooksRes.config || webhooksRes;
  if (backupsRes && Array.isArray(backupsRes.backups)) state.settingsBackups = backupsRes.backups;
  if (tgRes) state.settingsTelegramBridge = tgRes.bridge || tgRes.config || tgRes;
  if (invitesRes && Array.isArray(invitesRes.invites)) state.settingsInvites = invitesRes.invites;
  if (remoteRes && remoteRes.ok !== false) state.remoteAccess = remoteRes;
  if (computerRes && computerRes.ok !== false) state.computerStatus = computerRes;
  if ($('settingsDialog')?.open) renderSettingsModal();
}

async function createWorkspaceSnapshot() {
  try {
    const res = await api('/api/backups', { method: 'POST', body: '{}' });
    const created = res?.backup || (res?.name ? res : null);
    if (created) state.settingsLastBackup = created;
    if (Array.isArray(res?.backups)) {
      state.settingsBackups = res.backups;
      if (state.settingsData) state.settingsData.backups = res.backups;
    } else {
      const listRes = await api('/api/backups').catch(() => null);
      if (Array.isArray(listRes?.backups)) {
        state.settingsBackups = listRes.backups;
        if (state.settingsData) state.settingsData.backups = listRes.backups;
      }
    }
    showToast(`Verified snapshot created${created?.name ? ` (${created.name})` : ''}`, 'success', 3500);
    if ($('settingsDialog')?.open) renderSettingsModal();
    return created;
  } catch (err) {
    showToast(err.message, 'error');
    if ($('settingsDialog')?.open) renderSettingsModal();
    return null;
  }
}

async function openSettingsDialog(tab = 'general') {
  if (isTeammateSession()) return;
  state.settingsTab = tab || 'general';
  state.settingsLastBackup = null;
  state.webhookTestResult = null;
  state.createdInvite = null;
  state.inviteError = '';
  renderSettingsModal();
  if (!$('settingsDialog').open) $('settingsDialog').showModal();
  await loadSettingsData();
}

function bindSettingsDialog() {
  $('settingsBtn')?.addEventListener('click', () => openSettingsDialog('general'));
  $('sidebarSettingsBtn')?.addEventListener('click', () => openSettingsDialog('general'));
  $('closeSettingsBtn')?.addEventListener('click', () => $('settingsDialog').close());
  $('settingsDialog')?.addEventListener('click', (e) => {
    if (e.target === $('settingsDialog')) $('settingsDialog').close();
  });
  $('settingsNav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-settings-tab]');
    if (!btn) return;
    state.settingsTab = btn.dataset.settingsTab;
    renderSettingsModal();
  });
  $('settingsTabGeneral')?.addEventListener('click', (e) => {
    const jump = e.target.closest('[data-settings-jump-tab]');
    if (!jump) return;
    state.settingsTab = jump.dataset.settingsJumpTab;
    renderSettingsModal();
  });
  $('settingsTabDynamic')?.addEventListener('change', async (e) => {
    const compReadCb = e.target.closest('[data-toggle-computer-read-approval]');
    if (compReadCb) {
      await handleToggleComputerUse(Boolean(state.computerStatus?.enabled), {
        requireApprovalForRead: Boolean(compReadCb.checked),
      });
      return;
    }
    const kindSel = e.target.closest('[data-webhook-kind]');
    if (kindSel) {
      const form = kindSel.closest('[data-settings-webhook-form]');
      const tgWrap = form?.querySelector('[data-webhook-telegram-wrap]');
      if (tgWrap) tgWrap.classList.toggle('hidden', kindSel.value !== 'telegram');
      return;
    }
    const enToggle = e.target.closest('[data-settings-webhook-form] input[name="enabled"]');
    if (enToggle) {
      const lbl = enToggle.closest('.settings-switch')?.querySelector('span');
      if (lbl) lbl.textContent = enToggle.checked ? 'Enabled' : 'Off';
    }
  });
  $('setShowRoster')?.addEventListener('change', (e) => {
    setDesktopRosterVisible(e.target.checked);
  });
  $('settingsGeneralForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          hubName: $('setHubName').value.trim(),
          defaultHuman: $('setDefaultHuman').value.trim(),
        }),
      });
      if (state.settingsData) {
        state.settingsData.settings = res.settings;
        state.settingsData.effective = res.effective;
      }
      state.publicConfig = { ...state.publicConfig, ...res.effective };
      $('hubNameEl').textContent = state.publicConfig.hubName || 'Agent Hub Studio';
      updateDocumentTitle();
      showToast('Hub identity saved', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('settingsTabDynamic')?.addEventListener('submit', async (e) => {
    const autoForm = e.target.closest('[data-settings-autoupdate-form]');
    if (autoForm) {
      e.preventDefault();
      const autoUpdateClis = autoForm.querySelector('[name="autoUpdateClis"]')?.checked === true;
      const autoUpdateIntervalHours = Number(autoForm.querySelector('[name="autoUpdateIntervalHours"]')?.value || 24);
      const autoUpdateProviders = [...autoForm.querySelectorAll('[name="autoUpdateProviders"]:checked')].map((i) => i.value);
      try {
        const res = await api('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify({ autoUpdateClis, autoUpdateIntervalHours, autoUpdateProviders }),
        });
        if (state.settingsData) state.settingsData.settings = res.settings;
        state.publicConfig.autoUpdateClis = Boolean(res.settings.autoUpdateClis);
        renderSettingsModal();
        showToast(autoUpdateClis ? 'Automatic idle CLI updates enabled' : 'Automatic CLI updates turned off', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const safetyForm = e.target.closest('[data-settings-safety-form]');
    if (safetyForm) {
      e.preventDefault();
      const defaultApprovalMode = safetyForm.querySelector('[name="defaultApprovalMode"]')?.value || 'ask';
      const maxHops = Number(safetyForm.querySelector('[name="maxHops"]')?.value || 4);
      try {
        const res = await api('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify({ defaultApprovalMode, maxHops }),
        });
        if (state.settingsData) {
          state.settingsData.settings = res.settings;
          state.settingsData.effective = res.effective;
        }
        state.publicConfig.defaultApprovalMode = res.settings.defaultApprovalMode;
        renderSettingsModal();
        showToast('Safety defaults saved', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const webhookForm = e.target.closest('[data-settings-webhook-form]');
    if (webhookForm) {
      e.preventDefault();
      const enabled = webhookForm.querySelector('[name="enabled"]')?.checked === true;
      const kind = webhookForm.querySelector('[name="kind"]')?.value || 'ntfy';
      const url = webhookForm.querySelector('[name="url"]')?.value?.trim() || '';
      const token = webhookForm.querySelector('[name="token"]')?.value || '';
      const chat_id = webhookForm.querySelector('[name="chat_id"]')?.value?.trim() || '';
      const events = [...webhookForm.querySelectorAll('[name="events"]:checked')].map((i) => i.value);
      const payload = { enabled, kind, url, chat_id, events };
      if (token.trim()) payload.token = token.trim();
      state.webhookSaving = true;
      state.webhookTestResult = null;
      renderSettingsModal();
      try {
        const res = await api('/api/webhooks', { method: 'PUT', body: JSON.stringify(payload) });
        state.settingsWebhook = res.webhook || res.config || res;
        showToast(enabled ? 'Push webhooks saved and enabled' : 'Push webhook settings saved (OFF)', 'success');
      } catch (err) {
        state.webhookTestResult = { ok: false, message: err.message };
        showToast(err.message, 'error');
      } finally {
        state.webhookSaving = false;
        renderSettingsModal();
      }
      return;
    }
    const tgForm = e.target.closest('[data-settings-telegram-form]');
    if (tgForm) {
      e.preventDefault();
      const enabled = tgForm.querySelector('[name="enabled"]')?.checked === true;
      const token = tgForm.querySelector('[name="token"]')?.value?.trim() || '';
      const rawIds = tgForm.querySelector('[name="allowedChatIds"]')?.value || '';
      const allowedChatIds = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
      const channel = tgForm.querySelector('[name="channel"]')?.value || 'general';
      const payload = { enabled, allowedChatIds, channel };
      if (token) payload.token = token;
      state.telegramSaving = true;
      state.telegramTestResult = null;
      renderSettingsModal();
      try {
        const res = await api('/api/bridges/telegram', { method: 'PUT', body: JSON.stringify(payload) });
        state.settingsTelegramBridge = res.bridge || res.config || res;
        showToast(enabled ? 'Telegram bridge saved and enabled' : 'Telegram bridge saved (OFF)', 'success');
      } catch (err) {
        state.telegramTestResult = { ok: false, message: err.message };
        showToast(err.message, 'error');
      } finally {
        state.telegramSaving = false;
        renderSettingsModal();
      }
      return;
    }
    const inviteForm = e.target.closest('[data-invite-create-form]');
    if (inviteForm) {
      e.preventDefault();
      const handle = (inviteForm.querySelector('[name="handle"]')?.value || '').trim().replace(/^@+/, '');
      const display_name = (inviteForm.querySelector('[name="display_name"]')?.value || '').trim();
      const ttlRaw = inviteForm.querySelector('[name="ttl_hours"]')?.value ?? '';
      if (!handle) {
        state.inviteError = 'Teammate handle is required.';
        renderSettingsModal();
        return;
      }
      state.creatingInvite = true;
      state.inviteError = '';
      renderSettingsModal();
      try {
        const res = await createInvite({
          handle,
          ...(display_name ? { display_name } : {}),
          ttl_hours: ttlRaw === '' ? 0 : Number(ttlRaw),
        });
        state.createdInvite = res;
        const fresh = await listInvites().catch(() => null);
        if (Array.isArray(fresh?.invites)) {
          state.settingsInvites = fresh.invites;
        } else if (res?.invite) {
          state.settingsInvites = [res.invite, ...(state.settingsInvites || [])];
        }
        showToast(`Invite link created for @${res?.invite?.handle || handle}`, 'success', 3000);
      } catch (err) {
        state.inviteError = err?.message || 'Could not create invite';
        showToast(state.inviteError, 'error', 4000);
      } finally {
        state.creatingInvite = false;
        renderSettingsModal();
      }
    }
  });
  $('settingsTabDynamic')?.addEventListener('click', async (e) => {
    const refreshBtn = e.target.closest('[data-refresh-cli-models]');
    if (refreshBtn) {
      const pid = refreshBtn.dataset.refreshCliModels;
      refreshBtn.disabled = true;
      refreshBtn.textContent = 'Refreshing…';
      try {
        const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models?refresh=true`);
        await loadSettingsData({ refreshProviders: true });
        showToast(res.ok ? `Loaded ${res.models.length} live models from ${pid}` : res.error || 'Could not load models', res.ok ? 'success' : 'error');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        renderSettingsModal();
      }
      return;
    }
    const updBtn = e.target.closest('[data-update-cli]');
    if (updBtn) {
      const pid = updBtn.dataset.updateCli;
      state.updatingCliProvider = pid;
      renderSettingsModal();
      try {
        const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/update`, { method: 'POST', body: '{}' });
        showToast(res.summary || `${pid} update finished`, res.ok ? 'success' : 'error', 4500);
        await loadSettingsData({ refreshProviders: true });
      } catch (err) {
        showToast(err.message, 'error', 4500);
      } finally {
        state.updatingCliProvider = null;
        renderSettingsModal();
      }
      return;
    }
    const pauseBtn = e.target.closest('[data-settings-toggle-pause]');
    if (pauseBtn) {
      const pause = pauseBtn.dataset.settingsTogglePause === 'pause';
      try {
        await togglePauseRunners(pause);
        renderSettingsModal();
        renderBoard();
        showToast(pause ? 'All managed agents paused' : 'Managed agents resumed', pause ? 'info' : 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const revRule = e.target.closest('[data-settings-revoke-rule]');
    if (revRule) {
      const id = revRule.dataset.settingsRevokeRule;
      try {
        await api(`/api/runner/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.settingsRules = (state.settingsRules || []).filter((r) => r.id !== id);
        renderSettingsModal();
        showToast('Approval rule revoked', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const editAgent = e.target.closest('[data-settings-edit-agent]');
    if (editAgent) {
      $('settingsDialog').close();
      openAgentsModal(editAgent.dataset.settingsEditAgent);
      return;
    }
    const restoreAgentBtn = e.target.closest('[data-settings-restore-agent]');
    if (restoreAgentBtn) {
      try {
        await restoreExternalAgent(restoreAgentBtn.dataset.settingsRestoreAgent, restoreAgentBtn.dataset.channel || null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const openOther = e.target.closest('[data-settings-open]');
    if (openOther) {
      $('settingsDialog').close();
      if (openOther.dataset.settingsOpen === 'connect') openConnectDialog();
      else if (openOther.dataset.settingsOpen === 'agents') openAgentsModal();
      else if (openOther.dataset.settingsOpen === 'onboarding') openOnboardingWizard({ refresh: true });
      return;
    }
    const toggleCompBtn = e.target.closest('[data-toggle-computer-use]');
    if (toggleCompBtn) {
      await handleToggleComputerUse(toggleCompBtn.dataset.toggleComputerUse === 'enable');
      return;
    }
    if (e.target.closest('[data-export-computer-audit]')) {
      await handleExportComputerAudit();
      return;
    }
    const testTgBtn = e.target.closest('[data-settings-test-telegram]');
    if (testTgBtn) {
      state.telegramTesting = true;
      state.telegramTestResult = null;
      renderSettingsModal();
      try {
        const res = await api('/api/bridges/telegram/test', { method: 'POST', body: '{}' });
        const ok = res?.ok !== false;
        state.telegramTestResult = {
          ok,
          message: res?.message || (ok ? `Connected to Telegram bot${res?.bot?.username ? ` @${res.bot.username}` : ''}.` : res?.error || 'Telegram test failed.'),
        };
        showToast(state.telegramTestResult.message, ok ? 'success' : 'error', 3500);
      } catch (err) {
        state.telegramTestResult = { ok: false, message: err.message };
        showToast(err.message, 'error', 4000);
      } finally {
        state.telegramTesting = false;
        renderSettingsModal();
      }
      return;
    }
    const testWebhookBtn = e.target.closest('[data-settings-test-webhook]');
    if (testWebhookBtn) {
      state.webhookTesting = true;
      state.webhookTestResult = null;
      renderSettingsModal();
      try {
        const res = await api('/api/webhooks/test', { method: 'POST', body: '{}' });
        const ok = res?.ok !== false;
        state.webhookTestResult = {
          ok,
          message: res?.message || (ok ? 'Test webhook delivered cleanly.' : res?.error || 'Webhook test failed.'),
        };
        showToast(state.webhookTestResult.message, ok ? 'success' : 'error', 3500);
      } catch (err) {
        state.webhookTestResult = { ok: false, message: err.message };
        showToast(err.message, 'error', 4000);
      } finally {
        state.webhookTesting = false;
        renderSettingsModal();
      }
      return;
    }
    const backupBtn = e.target.closest('[data-settings-create-backup]');
    if (backupBtn) {
      backupBtn.disabled = true;
      backupBtn.textContent = 'Creating…';
      await createWorkspaceSnapshot();
      return;
    }
    const expBtn = e.target.closest('[data-settings-export]');
    if (expBtn) {
      triggerExport(expBtn.dataset.settingsExport);
      return;
    }
    if (e.target.closest('[data-export-audit-jsonl]')) {
      exportAuditLogJsonl();
      return;
    }
    if (e.target.closest('[data-toggle-chatgpt-origins]')) {
      await toggleChatGPTOrigins();
      return;
    }
    const copyRemoteBtn = e.target.closest('[data-copy-remote-text]');
    if (copyRemoteBtn) {
      await copyToClipboard(copyRemoteBtn.dataset.copyRemoteText, copyRemoteBtn.dataset.copyLabel || 'Copied');
      return;
    }
    const copyInvBtn = e.target.closest('[data-copy-invite-link]');
    if (copyInvBtn) {
      await copyToClipboard(copyInvBtn.dataset.copyInviteLink, 'Invite link copied');
      return;
    }
    if (e.target.closest('[data-dismiss-invite-link]')) {
      state.createdInvite = null;
      renderSettingsModal();
      return;
    }
    const revokeInvBtn = e.target.closest('[data-revoke-invite]');
    if (revokeInvBtn) {
      const id = revokeInvBtn.dataset.revokeInvite;
      revokeInvBtn.disabled = true;
      try {
        const res = await revokeInvite(id);
        const updated = res?.invite || null;
        if (updated) {
          state.settingsInvites = (state.settingsInvites || []).map((inv) =>
            String(inv.id) === String(id) ? { ...inv, ...updated } : inv,
          );
        } else {
          const fresh = await listInvites().catch(() => null);
          if (Array.isArray(fresh?.invites)) state.settingsInvites = fresh.invites;
        }
        showToast('Teammate invite revoked', 'info', 2600);
        renderSettingsModal();
      } catch (err) {
        showToast(err?.message || 'Could not revoke invite', 'error');
        if (revokeInvBtn.isConnected) revokeInvBtn.disabled = false;
      }
    }
  });
}

// ---------------- Event Wiring ----------------

let showStudio;
let showGitChanges;

function bindEvents() {
  setUnauthorizedHandler(showAuthDialog);
  showGitChanges = bindGitChanges({ workspace: currentWorkspace, isOwner: () => !isTeammateSession() });
  $('changesBtn').addEventListener('click', () => {
    closeMobileOverflowMenu();
    showGitChanges();
  });
  showStudio = bindStudio({
    channel: composerChannel,
    roomName: channelLabel,
    isOwner: () => !isTeammateSession(),
    agents: () => openAgentsModal(),
    approvals: openNeedsYouDrawer,
    connect: openConnectDialog,
  });
  threadLibrary = createThreadLibrary({
    workspace: currentWorkspace,
    isOwner: () => !isTeammateSession(),
    roomName: channelLabel,
    currentThread: () => state.threadData?.root,
    handoff: openHandoffDialog,
    review: thread => handlePickCompareWinner(null, thread.root.seq, thread),
    notify: showToast,
    open: row => {
      if (row.channel !== state.channel) selectChannel(row.channel);
      else switchView('chat');
      openThread(row.seq);
    },
  });
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-recover-thread]');
    if (!btn || isTeammateSession()) return;
    const msg = findLoadedMessageBySeq(btn.dataset.recoverThread);
    if (msg) openHandoffDialog({ channel: msg.channel, reply_to: msg.reply_to || msg.seq, from_agent: msg.sender });
  });

  // Navigation tabs
  document.querySelectorAll('.view-tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-ui-mode-btn]').forEach((btn) => {
    btn.addEventListener('click', () => applyWorkspaceMode(btn.dataset.uiModeBtn));
  });
  $('updateAvailableBtn')?.addEventListener('click', () => window.location.reload());

  // Channel selection (delegated)
  $('channelList').addEventListener('toggle', (e) => {
    if (e.target.id === 'archivedChannels') {
      state.archivedOpen = e.target.open;
      lastChannelListHtml = null;
    } else if (e.target.id === 'pinnedChannels') {
      state.pinnedGroupOpen = e.target.open;
      lastChannelListHtml = null;
    }
  }, true);
  bindChannelMenu($('channelList'), {
    getChannel: (name) => state.channels.find((c) => c.name === name),
    getUnread: (name) => state.unreadByChannel[name] || 0,
    isMuted: (name) => isChannelMuted(state.mutedChannels, name, state.workspaceId),
    onMarkRead(name) {
      delete state.unreadByChannel[name];
      if (state.latestSeq > 0) state.lastReadByChannel = saveLastRead(window.localStorage, name, state.latestSeq, state.workspaceId);
      if (state.channel === name) {
        state.unreadDividerSeq = null;
        renderMessages({ stickToBottom: false });
      }
      renderChannels();
      showToast(`Marked #${channelLabel(name)} as read`, 'info', 1800);
    },
    onToggleMute(name) {
      state.mutedChannels = toggleMutedChannel(window.localStorage, name, state.workspaceId);
      const muted = isChannelMuted(state.mutedChannels, name, state.workspaceId);
      renderChannels();
      updateDocumentTitle();
      showToast(
        muted ? `Muted #${channelLabel(name)} (direct @mentions still notify)` : `Unmuted #${channelLabel(name)}`,
        'info',
        2400,
      );
    },
    onRename(name) {
      openChannelDialog(name, 'name');
    },
    onEditTopic(name) {
      openChannelDialog(name, 'topic');
    },
    async onToggleArchive(name, ch) {
      if (ch?.archived) {
        try {
          await api(`/api/channels/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
          await refreshChannels();
          renderChannels();
          updateHeader();
          showToast(`#${channelLabel(name)} is active again`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else {
        openChannelDialog(name);
        if (chDlg.name === name && $('channelDialog').open) showChannelConfirm('archive');
      }
    },
    onCopyName(name) {
      const lbl = channelLabel(name);
      copyToClipboard(`#${lbl}`, `Copied #${lbl}`);
    },
    onSettings: openChannelDialog,
    onDelete(name) {
      openChannelDialog(name);
      if (chDlg.name === name && $('channelDialog').open) showChannelConfirm('delete');
    },
  });
  // v4.0.0: Append Pin room / Unpin room menu item for custom channels (never touching #general)
  $('channelList').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('[data-ch], [data-ch-menu]');
    const name = row?.dataset.ch || row?.dataset.chMenu;
    if (name && name !== 'all') injectPinMenuItemForChannel(name, row);
  });
  $('channelList').addEventListener('click', (e) => {
    const more = e.target.closest('[data-ch-menu]');
    if (more) {
      injectPinMenuItemForChannel(more.dataset.chMenu, more);
      return;
    }
    const btn = e.target.closest('[data-ch]');
    if (!btn) return;
    selectChannel(btn.dataset.ch);
  });
  $('channelList').addEventListener('keydown', (e) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const row = e.target.closest('[data-ch], [data-ch-menu]');
      const name = row?.dataset.ch || row?.dataset.chMenu;
      if (name && name !== 'all') injectPinMenuItemForChannel(name, row);
    }
  });
  $('markAllReadBtn')?.addEventListener('click', markAllChannelsRead);
  $('shortcutsBtn')?.addEventListener('click', openShortcutsDialog);
  $('closeShortcutsBtn')?.addEventListener('click', () => $('shortcutsDialog').close());
  $('shortcutsDialog')?.addEventListener('click', (e) => {
    if (e.target === $('shortcutsDialog')) $('shortcutsDialog').close();
  });
  $('versionBadge')?.addEventListener('click', () => openAboutDialog());
  $('feedbackBtn').addEventListener('click', openFeedbackDialog);
  document.querySelectorAll('[data-open-feedback]').forEach((btn) => btn.addEventListener('click', openFeedbackDialog));
  $('settingsAboutBtn')?.addEventListener('click', () => openAboutDialog());
  $('closeAboutBtn')?.addEventListener('click', () => $('aboutDialog').close());
  $('aboutDialog')?.addEventListener('click', (e) => {
    if (e.target === $('aboutDialog')) $('aboutDialog').close();
  });
  $('checkUpdatesBtn')?.addEventListener('click', () => checkForAboutUpdates());
  $('copyDiagBtn')?.addEventListener('click', async () => {
    const info = state.aboutInfo || (await loadAboutInfo({ allowHealthFallback: false })) || { version: state.serverVersion };
    await copyToClipboard(buildAboutDiagnosticsMarkdown(info), 'Sanitized diagnostics copied');
  });
  $('aboutOpenUsageBtn')?.addEventListener('click', () => openUsageDialog());
  $('closeUsageBtn')?.addEventListener('click', () => $('usageDialog')?.close());
  $('refreshUsageBtn')?.addEventListener('click', () => loadUsageData());
  $('usageDialog')?.addEventListener('click', (e) => {
    if (e.target === $('usageDialog')) $('usageDialog').close();
  });

  // New channel inline popover
  $('newChannelBtn').addEventListener('click', () => {
    if ($('newChannelForm').classList.contains('hidden')) openNewChannelForm();
    else $('newChannelForm').classList.add('hidden');
  });
  bindSettingsDialog();
  bindWorkspaceDialog();
  bindChannelDialog();
  bindMemoryDialog();
  $('cancelChBtn').addEventListener('click', () => $('newChannelForm').classList.add('hidden'));
  $('saveChBtn').addEventListener('click', async () => {
    const name = $('newChName').value.trim();
    if (!name) return;
    try {
      const res = await api('/api/channels', {
        method: 'POST',
        body: JSON.stringify({
          name,
          topic: $('newChTopic').value.trim(),
          workspace_id: state.workspaceId || 'default',
          created_by: state.currentSender,
          agents: [...document.querySelectorAll('#newChAgents input:checked')].map((i) => i.value),
        }),
      });
      $('newChName').value = '';
      $('newChTopic').value = '';
      $('newChannelForm').classList.add('hidden');
      state.channel = res.channel.name;
      await loadOverview();
      switchView('chat');
      await loadMessages();
      showToast(`Channel #${channelLabel(res.channel)} ready`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Topbar controls & mobile overflow menu
  $('mobileMenuBtn').addEventListener('click', () => {
    closeMobileOverflowMenu();
    openLeftDrawer();
  });
  $('mobileSearchToggle')?.addEventListener('click', () => {
    closeMobileOverflowMenu();
    const topbar = document.querySelector('.topbar');
    const open = topbar ? topbar.classList.toggle('is-mobile-search-open') : false;
    $('mobileSearchToggle')?.setAttribute('aria-expanded', String(open));
    if (open) {
      $('searchBox')?.focus();
    } else if ($('searchBox')?.value) {
      $('clearSearchBtn')?.click();
    }
  });
  $('mobileMoreBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('mobileOverflowMenu');
    if (!menu) return;
    const willOpen = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !willOpen);
    $('mobileMoreBtn')?.setAttribute('aria-expanded', String(willOpen));
    for (const proxy of menu.querySelectorAll('[data-mobile-proxy]')) {
      const source = $(proxy.dataset.mobileProxy);
      proxy.classList.toggle('hidden', !source || source.offsetWidth > 0 ||
        (proxy.classList.contains('chat-only') && state.view !== 'chat'));
    }
    if (willOpen) [...menu.querySelectorAll('button')].find((b) => b.offsetWidth && !b.disabled)?.focus();
  });
  $('mobileOverflowMenu')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeMobileOverflowMenu();
      $('mobileMoreBtn').focus();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll('button')].filter((b) => b.offsetWidth && !b.disabled);
    const i = items.indexOf(document.activeElement);
    items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
  });
  $('mobileOverflowMenu')?.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== $('mobileMoreBtn')) closeMobileOverflowMenu();
  });
  $('mobileOverflowMenu')?.addEventListener('click', (e) => {
    const proxy = e.target.closest('[data-mobile-proxy]');
    if (proxy) {
      const targetId = proxy.dataset.mobileProxy;
      closeMobileOverflowMenu();
      $('mobileMoreBtn').focus();
      $(targetId)?.click();
      return;
    }
    if (e.target.closest('#settingsBtn')) {
      closeMobileOverflowMenu();
    }
  });
  document.addEventListener('click', (e) => {
    const menu = $('mobileOverflowMenu');
    if (menu && !menu.classList.contains('hidden') && e.target.isConnected && !e.target.closest('.mobile-overflow-wrap, #mobileOverflowMenu')) {
      closeMobileOverflowMenu();
    }
    if (state.attentionExpanded && e.target.isConnected && !e.target.closest('#attentionStrip')) {
      state.attentionExpanded = false;
      renderAttention();
    }
  });
  $('rosterToggleBtn').addEventListener('click', () => {
    closeMobileOverflowMenu();
    if (window.innerWidth <= 1120 || state.threadData || state.diffOpen || state.inspectedAgentId) {
      openRoomRoster();
    } else {
      const collapsed = $('appShell').classList.contains('roster-collapsed');
      setDesktopRosterVisible(collapsed);
    }
  });
  $('closeRosterBtn').addEventListener('click', closeMobileDrawers);
  $('drawerBackdrop').addEventListener('click', closeMobileDrawers);
  $('closeThreadBtn').addEventListener('click', closeThread);
  $('threadHandoffBtn').addEventListener('click', () => openHandoffDialog());
  $('closeKitchenBtn').addEventListener('click', closeKitchenInspector);

  $('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  $('exportBtn').addEventListener('click', () => triggerExport('md'));
  $('exportReplayBtn')?.addEventListener('click', () => triggerExport('replay'));
  $('soundToggleBtn')?.addEventListener('click', toggleSoundCues);
  $('inspectorToggleBtn')?.addEventListener('click', toggleInspectorDialog);
  $('closeInspectorBtn')?.addEventListener('click', () => $('inspectorDialog')?.close());
  $('refreshInspectorBtn')?.addEventListener('click', loadMcpTraces);
  $('inspectorDialog')?.addEventListener('click', (e) => {
    if (e.target === $('inspectorDialog')) $('inspectorDialog').close();
  });
  $('inspectorBody')?.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-trace-agent]');
    if (!sel) return;
    state.mcpTraceFilter.agent = sel.value || 'all';
    renderInspector();
  });
  $('inspectorBody')?.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-trace-query]');
    if (!inp) return;
    state.mcpTraceFilter.query = inp.value;
    renderInspector();
  });
  $('inspectorBody')?.addEventListener('click', async (e) => {
    const clearBtn = e.target.closest('[data-trace-clear]');
    if (!clearBtn) return;
    if (state.mcpTraceFilter.query || state.mcpTraceFilter.agent !== 'all') {
      state.mcpTraceFilter = { query: '', agent: 'all' };
    } else {
      state.mcpTraces = [];
      syncInspectorPill();
      api('/api/mcp/traces', { method: 'DELETE' }).catch(() => {});
    }
    renderInspector();
  });

  // Playbooks launcher (empty state strip + Command Palette modal)
  $('closePlaybooksBtn')?.addEventListener('click', () => $('playbooksDialog')?.close());
  $('playbooksDialog')?.addEventListener('click', (e) => {
    if (e.target === $('playbooksDialog')) $('playbooksDialog').close();
  });
  for (const el of [$('playbookStrip'), $('playbooksModalBody')]) {
    el?.addEventListener('click', (e) => {
      const missionBtn = e.target.closest('[data-mission-action]');
      if (missionBtn) {
        const act = missionBtn.dataset.missionAction;
        if (act === 'connect') openConnectDialog();
        else if (act === 'agents') openAgentsModal();
        else if (act === 'toggle-ui-mode') {
          applyWorkspaceMode(state.uiMode === 'simple' ? 'full' : 'simple');
        } else if (act === 'playbooks') {
          state.missionPlaybooksOpen = !state.missionPlaybooksOpen;
          renderPlaybookStrip();
          if (state.missionPlaybooksOpen) {
            $('missionPlaybooksWrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
        return;
      }
      const btn = e.target.closest('[data-run-playbook]');
      if (btn) launchPlaybook(btn.dataset.runPlaybook);
    });
  }

  // Attention Inbox strip delegation
  $('attentionStrip')?.addEventListener('click', async (e) => {
    if (e.target.closest('[data-attention-toggle]')) {
      e.stopPropagation();
      state.attentionExpanded = !state.attentionExpanded;
      renderAttention();
      return;
    }
    if (e.target.closest('[data-attention-mark-read]')) {
      await markAttentionRead();
      return;
    }
    const jumpEl = e.target.closest('[data-jump-seq]');
    if (jumpEl) {
      state.attentionExpanded = false;
      renderAttention();
      await jumpToMessageInChannel(Number(jumpEl.dataset.jumpSeq), jumpEl.dataset.jumpCh || null);
      return;
    }
    const approvalEl = e.target.closest('[data-board-jump-approval]');
    if (approvalEl && approvalEl.dataset.boardJumpApproval) {
      state.attentionExpanded = false;
      renderAttention();
      jumpToApprovalById(approvalEl.dataset.boardJumpApproval);
      return;
    }
    if (e.target.closest('[data-open-board]')) {
      state.attentionExpanded = false;
      switchView('board');
      return;
    }
    const claimsEl = e.target.closest('[data-open-claims]');
    if (claimsEl) {
      state.attentionExpanded = false;
      switchView('claims');
      const key = claimsEl.dataset.scopeKey;
      if (key) {
        setTimeout(() => {
          const card = $('claimsList')?.querySelector(`[data-scope-key="${CSS.escape(key)}"]`);
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('highlight-flash');
            setTimeout(() => card.classList.remove('highlight-flash'), 1600);
          }
        }, 180);
      }
    }
  });

  // Diff Review Comment Chips bar + inline diff comment hook
  setDiffCommentHandler(attachDiffChip);
  $('diffChipsBar')?.addEventListener('click', async (e) => {
    const openBtn = e.target.closest('[data-open-file]');
    if (openBtn) {
      await openFileInEditor(openBtn.dataset.openFile);
      return;
    }
    const remBtn = e.target.closest('[data-remove-diff-chip]');
    if (remBtn) {
      state.diffChips = state.diffChips.filter((c) => c.id !== remBtn.dataset.removeDiffChip);
      renderDiffChipsBar();
      return;
    }
    if (e.target.closest('[data-clear-diff-chips]')) {
      state.diffChips = [];
      renderDiffChipsBar();
    }
  });

  function syncNotifyToggleBtn() {
    const on = isDesktopNotifyEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted';
    $('notifyToggleBtn').setAttribute('aria-pressed', String(on));
    $('notifyToggleBtn').classList.toggle('active-toggle', on);
    if ($('notifyLabelText')) $('notifyLabelText').textContent = on ? 'Notifications: On' : 'Notifications: Off';
    $('notifyToggleBtn').title = on
      ? 'Desktop notifications ON (Proposal Gates, Budget Alerts & @human mentions when hidden) — click to pause'
      : 'Desktop notifications OFF — click to enable native OS alerts';
  }
  syncNotifyToggleBtn();
  $('notifyToggleBtn').addEventListener('click', async () => {
    const res = await toggleDesktopNotifications();
    syncNotifyToggleBtn();
    showToast(res.message, res.enabled ? 'success' : 'info');
  });

  $('pinnedToggleBtn').addEventListener('click', () => {
    state.pinnedOnly = !state.pinnedOnly;
    updateChatFilters();
    loadMessages();
  });

  $('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    if (state.es) state.es.close();
    showAuthDialog();
  });

  // Search box (debounced server FTS5)
  $('searchBox').addEventListener('input', (e) => {
    state.search = e.target.value;
    $('clearSearchBtn').classList.toggle('hidden', !state.search);
    clearTimeout(state.searchDebounce);
    state.searchDebounce = setTimeout(() => {
      if (state.view === 'chat') loadMessages();
      if (state.view === 'claims') {
        if (state.claimsViewMode === 'worktrees') renderClaims();
        else loadClaims();
      }
      if (state.view === 'findings') loadFindings();
    }, 180);
  });
  $('clearSearchBtn').addEventListener('click', () => {
    $('searchBox').value = '';
    state.search = '';
    $('clearSearchBtn').classList.add('hidden');
    if (state.view === 'chat') loadMessages();
    if (state.view === 'claims') {
      if (state.claimsViewMode === 'worktrees') renderClaims();
      else loadClaims();
    }
    if (state.view === 'findings') loadFindings();
  });

  // Kind filter pills + @Mentions toggle
  $('chatFiltersToggle').addEventListener('click', (event) => {
    const toggle = event.currentTarget;
    toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
    updateChatFilters();
  });
  $('chatFilterBar').addEventListener('click', (e) => {
    const mentionsBtn = e.target.closest('#mentionsOnlyBtn');
    if (mentionsBtn) {
      state.mentionsOnly = !state.mentionsOnly;
      updateChatFilters();
      loadMessages();
      return;
    }
    const pill = e.target.closest('[data-kind]');
    if (!pill) return;
    state.kindFilter = pill.dataset.kind;
    updateChatFilters();
    loadMessages();
  });

  // Load older & jump bottom
  $('loadOlderBtn').addEventListener('click', () => {
    if (!state.messages.length) return;
    loadMessages({ beforeSeq: state.messages[0].seq, appendOlder: true });
  });
  $('jumpBottomBtn').addEventListener('click', () => {
    const pane = $('viewChat');
    pane.scrollTop = pane.scrollHeight;
    state.unreadBelow = 0;
    $('jumpBottomBtn').classList.add('hidden');
    if (state.channel !== 'all' && state.messages.length) {
      const latestInCh = state.messages[state.messages.length - 1]?.seq || 0;
      if (latestInCh > 0) {
        state.lastReadByChannel = saveLastRead(window.localStorage, state.channel, latestInCh, state.workspaceId);
        state.unreadByChannel[state.channel] = 0;
        renderChannels();
      }
    }
    updateDocumentTitle();
  });

  // Delegated message interactions (copy code, copy file/seq, copy msg, mention click, react, reply, thread, pin, edit, delete, jump)
  $('messageList').addEventListener('keydown', (e) => {
    const ta = e.target.closest('[data-edit-textarea]');
    if (!ta) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      state.editingSeq = null;
      renderMessages({ stickToBottom: false });
      $('msgInput').focus();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      const seq = ta.dataset.editTextarea;
      $('messageList').querySelector(`[data-save-edit="${seq}"]`)?.click();
    }
  });

  $('messageList').addEventListener('click', async (e) => {
    const enableAutoWakeBtn = e.target.closest('[data-enable-auto-wake-agent]');
    if (enableAutoWakeBtn) {
      await enableAutoWakeForAgent(enableAutoWakeBtn.dataset.enableAutoWakeAgent, {
        channel: enableAutoWakeBtn.dataset.wakeChannel || composerChannel(),
        seq: Number(enableAutoWakeBtn.dataset.wakeSeq || 0),
        triggerBtn: enableAutoWakeBtn,
      });
      return;
    }

    const wakeBtn = e.target.closest('[data-wake-agent]');
    if (wakeBtn) {
      await wakeAgentNow(wakeBtn.dataset.wakeAgent, {
        channel: wakeBtn.dataset.wakeChannel || composerChannel(),
        seq: Number(wakeBtn.dataset.wakeSeq || 0),
        triggerBtn: wakeBtn,
      });
      return;
    }

    const resetBtn = e.target.closest('[data-reset-filters]');
    if (resetBtn) {
      resetFeedFilters();
      return;
    }

    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.code-block-wrap')?.querySelector('pre code')?.textContent || '';
      await copyToClipboard(code, 'Code block copied');
      return;
    }

    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      await copyMessageBySeq(Number(copyMsgBtn.dataset.copyMsg));
      return;
    }

    const readAloudBtn = e.target.closest('[data-read-aloud-seq]');
    if (readAloudBtn) {
      toggleReadAloud(Number(readAloudBtn.dataset.readAloudSeq));
      return;
    }

    const copyPromptLinkBtn = e.target.closest('[data-copy-prompt-link-seq]');
    if (copyPromptLinkBtn) {
      await copyPromptLinkBySeq(Number(copyPromptLinkBtn.dataset.copyPromptLinkSeq));
      return;
    }

    const decideBtn = e.target.closest('[data-decide-seq]');
    if (decideBtn) {
      const cardEl = decideBtn.closest('.proposal-card');
      const note = cardEl?.querySelector('[data-decide-note-seq]')?.value || '';
      await decideProposal(Number(decideBtn.dataset.decideSeq), decideBtn.dataset.decision, note, cardEl);
      return;
    }

    const revealBlindBtn = e.target.closest('[data-reveal-blind]');
    if (revealBlindBtn) {
      await revealBlindRound(revealBlindBtn.dataset.revealBlind, revealBlindBtn);
      return;
    }

    const crosscheckBlindBtn = e.target.closest('[data-crosscheck-blind]');
    if (crosscheckBlindBtn) {
      prefillBlindCrosscheck(crosscheckBlindBtn.dataset.crosscheckBlind, crosscheckBlindBtn.dataset.crosscheckTargets || '');
      return;
    }

    const pickWinnerBtn = e.target.closest('[data-pick-compare-winner]');
    if (pickWinnerBtn) {
      handlePickCompareWinner(
        pickWinnerBtn.dataset.pickCompareWinner,
        Number(pickWinnerBtn.dataset.compareRoot || 0),
      );
      return;
    }

    const openFileBtn = e.target.closest('[data-open-file]');
    if (openFileBtn) {
      if (e.shiftKey) {
        await copyToClipboard(openFileBtn.dataset.openFile, `Copied ${openFileBtn.dataset.openFile}`);
      } else {
        await openFileInEditor(openFileBtn.dataset.openFile);
      }
      return;
    }
    const dlAttBtn = e.target.closest('[data-download-attachment]');
    if (dlAttBtn) {
      await downloadAttachment(dlAttBtn.dataset.downloadAttachment, dlAttBtn.dataset.downloadName || 'attachment');
      return;
    }

    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      await copyToClipboard(copyBtn.dataset.copyText, `Copied ${copyBtn.dataset.copyText}`);
      return;
    }

    const mentionTag = e.target.closest('.mention-tag');
    if (mentionTag) {
      const handle = mentionTag.textContent.trim().replace(/^@/, '').toLowerCase();
      if (handle && e.altKey && state.agents.some((a) => a.id === handle)) {
        openKitchenInspector(handle);
      } else if (handle) {
        const box = $('msgInput');
        box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${handle} `;
        syncComposerRows(box, 2, 8);
        persistCurrentDraft();
        box.focus();
        updateNotifyBar();
        renderKitchenBarUI();
      }
      return;
    }

    const switchCh = e.target.closest('[data-switch-ch]');
    if (switchCh) {
      selectChannel(switchCh.dataset.switchCh, { resetPinned: false });
      return;
    }

    const jumpBtn = e.target.closest('[data-jump-seq]');
    if (jumpBtn) {
      jumpToMessage(Number(jumpBtn.dataset.jumpSeq));
      return;
    }

    const threadBtn = e.target.closest('[data-open-thread]');
    if (threadBtn) {
      openThread(Number(threadBtn.dataset.openThread));
      return;
    }

    const replyBtn = e.target.closest('[data-reply-seq]');
    if (replyBtn) {
      state.replyTo = Number(replyBtn.dataset.replySeq);
      $('replyText').textContent = `Replying to #${state.replyTo} (@${replyBtn.dataset.replySender})`;
      $('replyBanner').classList.remove('hidden');
      $('msgInput').focus();
      return;
    }

    const reactBtn = e.target.closest('[data-react-seq]');
    if (reactBtn) {
      try {
        await api(`/api/messages/${reactBtn.dataset.reactSeq}/reactions`, {
          method: 'POST',
          body: JSON.stringify({ agent: state.currentSender, reaction: reactBtn.dataset.reaction }),
        });
        if (reactBtn.dataset.reaction === 'ack') loadAttention();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const rememberBtn = e.target.closest('[data-remember-seq]');
    if (rememberBtn) {
      const m = state.messages.find((x) => x.seq === Number(rememberBtn.dataset.rememberSeq));
      if (m) openMemoryDialog({ content: m.body.slice(0, 1500), seq: m.seq, channel: m.channel });
      return;
    }
    const turnDiffBtn = e.target.closest('[data-open-turn-diff]');
    if (turnDiffBtn) {
      const fromRef = turnDiffBtn.dataset.checkpointFrom || turnDiffBtn.dataset.checkpointTo || '';
      openDiffDrawer(fromRef ? { scope: 'checkpoint', fromRef } : { scope: 'all' });
      return;
    }
    const diffFileBtn = e.target.closest('[data-open-diff-file]');
    if (diffFileBtn) {
      openDiffDrawer({ file: diffFileBtn.dataset.openDiffFile });
      return;
    }
    const rewindBtn = e.target.closest('[data-rewind-seq]');
    if (rewindBtn) {
      openRewindDialog(Number(rewindBtn.dataset.rewindSeq), rewindBtn.dataset.checkpointRef || '');
      return;
    }
    const forkBtn = e.target.closest('[data-fork-seq]');
    if (forkBtn) {
      openForkDialog(Number(forkBtn.dataset.forkSeq));
      return;
    }
    const saveSkillBtn = e.target.closest('[data-save-skill-seq]');
    if (saveSkillBtn) {
      openSaveSkillDialog(Number(saveSkillBtn.dataset.saveSkillSeq));
      return;
    }
    const pinBtn = e.target.closest('[data-pin-seq]');
    if (pinBtn) {
      const nextPin = pinBtn.dataset.pinned !== 'true';
      try {
        await api(`/api/messages/${pinBtn.dataset.pinSeq}/pin`, {
          method: 'POST',
          body: JSON.stringify({ pinned: nextPin }),
        });
        showToast(nextPin ? 'Message pinned' : 'Message unpinned', 'success', 2000);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const editStart = e.target.closest('[data-start-edit]');
    if (editStart) {
      const seq = Number(editStart.dataset.startEdit);
      state.editingSeq = seq;
      renderMessages({ stickToBottom: false });
      const ta = $('messageList').querySelector(`[data-edit-textarea="${seq}"]`);
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
      return;
    }

    if (e.target.closest('[data-cancel-edit]')) {
      state.editingSeq = null;
      renderMessages({ stickToBottom: false });
      return;
    }

    // "Send as new message…": prepare a draft with the edited text; the author still presses Send.
    const asNew = e.target.closest('[data-edit-as-new]');
    if (asNew) {
      const text = $('messageList').querySelector(`[data-edit-textarea="${asNew.dataset.editAsNew}"]`)?.value || '';
      state.editingSeq = null;
      renderMessages({ stickToBottom: false });
      const box = $('msgInput');
      box.value = box.value.trim() ? `${box.value.trim()}\n${text}` : text;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      updateNotifyBar();
      return;
    }

    const saveEdit = e.target.closest('[data-save-edit]');
    if (saveEdit) {
      const seq = Number(saveEdit.dataset.saveEdit);
      const ta = $('messageList').querySelector(`[data-edit-textarea="${seq}"]`);
      if (!ta) return;
      try {
        await api(`/api/messages/${seq}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: ta.value }),
        });
        state.editingSeq = null;
        // The message_updated event often lands before this resolves; redraw so the edit box closes.
        renderMessages({ stickToBottom: false });
        showToast(`Updated #${seq}`, 'success', 2000);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-seq]');
    if (delBtn) {
      if (!armDestructiveButton(delBtn)) return;
      const seq = Number(delBtn.dataset.deleteSeq);
      try {
        await api(`/api/messages/${seq}`, { method: 'DELETE' });
        showToast(`Deleted #${seq}`, 'info', 2000);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    // Mobile tap-to-reveal compact message actions bar (keeps 3x more chat visible on phones)
    if (window.innerWidth <= 780 && !e.target.closest('button, a, input, textarea, select, summary, pre, code')) {
      const row = e.target.closest('.msg-row');
      if (row) {
        const wasOpen = row.classList.contains('is-mobile-actions-open');
        $('messageList')
          .querySelectorAll('.msg-row.is-mobile-actions-open')
          .forEach((r) => r.classList.remove('is-mobile-actions-open'));
        if (!wasOpen) row.classList.add('is-mobile-actions-open');
      }
    }
  });

  // Thread drawer interactions & reply form (copy code, copy text/msg, reactions, #seq jump, compare view)
  $('threadMessages').addEventListener('click', async (e) => {
    const enableAutoWakeBtn = e.target.closest('[data-enable-auto-wake-agent]');
    if (enableAutoWakeBtn) {
      await enableAutoWakeForAgent(enableAutoWakeBtn.dataset.enableAutoWakeAgent, {
        channel: enableAutoWakeBtn.dataset.wakeChannel || state.threadData?.root?.channel || composerChannel(),
        seq: Number(enableAutoWakeBtn.dataset.wakeSeq || 0),
        triggerBtn: enableAutoWakeBtn,
      });
      return;
    }
    const wakeBtn = e.target.closest('[data-wake-agent]');
    if (wakeBtn) {
      await wakeAgentNow(wakeBtn.dataset.wakeAgent, {
        channel: wakeBtn.dataset.wakeChannel || state.threadData?.root?.channel || composerChannel(),
        seq: Number(wakeBtn.dataset.wakeSeq || 0),
        triggerBtn: wakeBtn,
      });
      return;
    }
    if (e.target.closest('[data-review-answers]')) {
      handlePickCompareWinner(null, state.threadData?.root?.seq);
      return;
    }
    const modeBtn = e.target.closest('[data-compare-mode]');
    if (modeBtn) {
      state.threadCompareMode = modeBtn.dataset.compareMode;
      renderThreadDrawer();
      applyRightPanelWidth({ expand: isCompareThreadWide() });
      return;
    }
    const revealBlindBtn = e.target.closest('[data-reveal-blind]');
    if (revealBlindBtn) {
      await revealBlindRound(revealBlindBtn.dataset.revealBlind, revealBlindBtn);
      return;
    }
    const crosscheckBlindBtn = e.target.closest('[data-crosscheck-blind]');
    if (crosscheckBlindBtn) {
      prefillBlindCrosscheck(crosscheckBlindBtn.dataset.crosscheckBlind, crosscheckBlindBtn.dataset.crosscheckTargets || '');
      return;
    }
    const pickWinnerBtn = e.target.closest('[data-pick-compare-winner]');
    if (pickWinnerBtn) {
      handlePickCompareWinner(
        pickWinnerBtn.dataset.pickCompareWinner,
        Number(pickWinnerBtn.dataset.compareRoot || state.threadData?.root?.seq || 0),
      );
      return;
    }
    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.code-block-wrap')?.querySelector('pre code')?.textContent || '';
      await copyToClipboard(code, 'Code block copied');
      return;
    }
    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      await copyMessageBySeq(Number(copyMsgBtn.dataset.copyMsg));
      return;
    }
    const readAloudBtn = e.target.closest('[data-read-aloud-seq]');
    if (readAloudBtn) {
      toggleReadAloud(Number(readAloudBtn.dataset.readAloudSeq));
      return;
    }
    const copyPromptLinkBtn = e.target.closest('[data-copy-prompt-link-seq]');
    if (copyPromptLinkBtn) {
      await copyPromptLinkBySeq(Number(copyPromptLinkBtn.dataset.copyPromptLinkSeq));
      return;
    }
    const decideBtn = e.target.closest('[data-decide-seq]');
    if (decideBtn) {
      const cardEl = decideBtn.closest('.proposal-card');
      const note = cardEl?.querySelector('[data-decide-note-seq]')?.value || '';
      await decideProposal(Number(decideBtn.dataset.decideSeq), decideBtn.dataset.decision, note, cardEl);
      return;
    }
    const openFileBtn = e.target.closest('[data-open-file]');
    if (openFileBtn) {
      if (e.shiftKey) {
        await copyToClipboard(openFileBtn.dataset.openFile, `Copied ${openFileBtn.dataset.openFile}`);
      } else {
        await openFileInEditor(openFileBtn.dataset.openFile);
      }
      return;
    }
    const dlAttBtn = e.target.closest('[data-download-attachment]');
    if (dlAttBtn) {
      await downloadAttachment(dlAttBtn.dataset.downloadAttachment, dlAttBtn.dataset.downloadName || 'attachment');
      return;
    }
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      await copyToClipboard(copyBtn.dataset.copyText, `Copied ${copyBtn.dataset.copyText}`);
      return;
    }
    const reactBtn = e.target.closest('[data-react-seq]');
    if (reactBtn) {
      try {
        await api(`/api/messages/${reactBtn.dataset.reactSeq}/reactions`, {
          method: 'POST',
          body: JSON.stringify({ agent: state.currentSender, reaction: reactBtn.dataset.reaction }),
        });
        if (reactBtn.dataset.reaction === 'ack') loadAttention();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-seq]');
    if (jumpBtn) {
      await jumpToMessageInChannel(
        Number(jumpBtn.dataset.jumpSeq),
        jumpBtn.dataset.jumpCh || state.threadData?.root?.channel || null,
      );
      return;
    }
    const mentionTag = e.target.closest('.mention-tag');
    if (mentionTag) {
      const handle = mentionTag.textContent.trim().replace(/^@/, '').toLowerCase();
      if (handle) {
        const box = $('threadReplyInput');
        box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${handle} `;
        syncComposerRows(box, 2, 6);
        box.focus();
      }
    }
  });
  $('threadReplyInput').addEventListener('input', () => syncComposerRows($('threadReplyInput'), 2, 6));
  $('threadReplyInput').addEventListener('paste', (e) => pasteScreenshot(e, 'thread'));
  $('removeThreadScreenshot').addEventListener('click', () => {
    clearScreenshot('thread');
    $('threadReplyInput').focus();
  });
  $('threadReplyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (sendingThread) return;
    const draft = screenshotDrafts.thread;
    if (draft?.items.some((item) => !item.url)) return showToast('Wait for the image previews before sending.', 'info');
    const submittedText = $('threadReplyInput').value;
    const body = submittedText.trim();
    if ((!body && !draft) || !state.threadData) return;
    const root = state.threadData.root;
    sendingThread = true;
    try {
      const handoff = parseHandoffSlashCommand(body);
      if (handoff) {
        if (handoff.error || draft) return showToast(handoff.error || 'Remove images before handing off a thread.', 'error');
        if (!await executeThreadHandoff(handoff, { channel: root.channel, reply_to: root.seq })) return;
      } else await api('/api/messages', {
        method: 'POST',
        ...(draft ? { headers: { 'Content-Type': 'application/json', 'X-Hub-Screenshot': '1' } } : {}),
        body: JSON.stringify({
          channel: root.channel,
          sender: state.currentSender,
          reply_to: root.seq,
          body,
          ...screenshotPayload(draft),
          wake: true,
        }),
      });
      if (state.threadSeq === root.seq && $('threadReplyInput').value === submittedText) {
        $('threadReplyInput').value = '';
        syncComposerRows($('threadReplyInput'), 2, 6);
      } else if (threadDrafts.get(root.seq) === submittedText) {
        threadDrafts.delete(root.seq);
      }
      if (draft && screenshotDrafts.thread === draft) clearScreenshot('thread');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      sendingThread = false;
    }
  });
  $('threadReplyInput').addEventListener('keydown', (e) => {
    if (isSendKey(e)) {
      e.preventDefault();
      $('threadReplyForm').requestSubmit();
    }
  });

  // Composer controls
  $('senderSelect').addEventListener('change', (e) => {
    if (isTeammateSession()) {
      const handle = String(currentActor()?.handle || '').trim();
      if (handle) {
        state.currentSender = handle;
        e.target.value = handle;
      }
      return;
    }
    state.currentSender = e.target.value;
    localStorage.setItem('ahub_sender', state.currentSender);
    populateAgentControls();
    updateNotifyBar();
    renderMessages({ stickToBottom: false });
    loadAttention();
    if (state.threadData) renderThreadDrawer();
  });
  $('toggleFilesBtn').addEventListener('click', () => {
    $('filesRow').classList.toggle('hidden');
    if (!$('filesRow').classList.contains('hidden')) $('filesInput').focus();
  });
  $('cancelReplyBtn').addEventListener('click', () => {
    state.replyTo = null;
    $('replyBanner').classList.add('hidden');
  });
  $('mentionChipBar').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-mention]');
    if (!chip) return;
    const box = $('msgInput');
    box.value = `${box.value}${box.value && !box.value.endsWith(' ') ? ' ' : ''}${chip.dataset.mention} `;
    box.focus();
    syncComposerRows(box, 2, 8);
    persistCurrentDraft();
    updateNotifyBar();
    renderKitchenBarUI();
  });
  $('mentionPopup').addEventListener('click', (e) => {
    const slashOpt = e.target.closest('[data-pick-slash]');
    if (slashOpt) {
      if (slashOpt.dataset.zeroArg === '1') {
        $('msgInput').value = slashOpt.dataset.pickSlash.trim();
        hideMentionPopup();
        sendCurrentMessage();
        return;
      }
      return insertSlashCompletion(slashOpt.dataset.pickSlash);
    }
    const fileOpt = e.target.closest('[data-pick-file]');
    if (fileOpt) return insertFileCompletion(fileOpt.dataset.pickFile);
    const opt = e.target.closest('[data-pick-mention]');
    if (opt) insertMentionCompletion(opt.dataset.pickMention);
  });

  $('sendBtn').addEventListener('click', sendCurrentMessage);
  $('msgInput').addEventListener('paste', (e) => pasteScreenshot(e, 'room'));
  $('fileAttachDraft')?.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-file-attach]');
    if (!rm) return;
    const idx = Number(rm.dataset.removeFileAttach);
    state.fileAttachments.splice(idx, 1);
    renderFileAttachmentsDraft();
  });
  for (const [target, buttonId, inputId] of [
    ['room', 'attachImageBtn', 'screenshotFileInput'],
    ['thread', 'attachThreadImageBtn', 'threadImageInput'],
  ]) {
    const input = $(inputId);
    $(buttonId).addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      attachAnyFiles(Array.from(input.files || []), target);
      input.value = '';
    });
  }

  // Drag-and-drop screenshots directly onto the composer or chat feed
  for (const dropZone of [$('composerWrap'), $('viewChat'), $('threadReplyForm')]) {
    let dragDepth = 0;
    const target = dropZone.id === 'threadReplyForm' ? 'thread' : 'room';
    const highlight = target === 'thread' ? dropZone : $('composerWrap');
    dropZone.addEventListener('dragenter', (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth += 1;
      highlight.classList.add('is-drop-target');
    });
    dropZone.addEventListener('dragover', (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
    });
    dropZone.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) highlight.classList.remove('is-drop-target');
    });
    dropZone.addEventListener('drop', (e) => {
      dragDepth = 0;
      highlight.classList.remove('is-drop-target');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (!dropped.length) return;
      e.preventDefault();
      attachAnyFiles(dropped, target);
    });
  }

  document.addEventListener('click', (event) => {
    const expandVisualBtn = event.target.closest('[data-expand-visual-seq]');
    if (expandVisualBtn) {
      openVisualReplyModal(
        Number(expandVisualBtn.dataset.expandVisualSeq),
        expandVisualBtn.dataset.visualTitle || '',
        expandVisualBtn.dataset.visualKind || '',
      );
      return;
    }
    const button = event.target.closest('[data-view-screenshot]');
    if (!button) return;
    const seq = button.dataset.viewScreenshot;
    const src = button.querySelector('img').src;
    const image = new Image();
    image.alt = button.querySelector('img')?.alt || `Screenshot #${seq}`;
    image.src = src;
    $('fullScreenshot').replaceChildren(image);
    $('downloadScreenshot').href = src;
    $('downloadScreenshot').download = `screenshot-${seq}-${Number(button.dataset.imageIndex || 0) + 1}`;
    $('screenshotDialog').showModal();
  });
  $('closeVisualDialogBtn')?.addEventListener('click', () => $('visualDialog')?.close());
  $('visualDialog')?.addEventListener('click', (event) => {
    if (event.target === $('visualDialog')) $('visualDialog').close();
  });
  $('visualDialog')?.addEventListener('close', () => $('visualDialogBody')?.replaceChildren());
  $('screenshotDialog').addEventListener('click', (event) => {
    if (event.target === $('screenshotDialog')) $('screenshotDialog').close();
  });
  $('screenshotDialog').addEventListener('close', () => $('fullScreenshot').replaceChildren());
  $('removeScreenshot').addEventListener('click', () => {
    clearScreenshot('room');
    $('msgInput').focus();
  });
  $('postChannelSelect').addEventListener('change', clearScreenshotForOtherChannel);
  $('msgInput').addEventListener('input', () => {
    state.mentionIdx = 0;
    syncComposerRows($('msgInput'), 2, 8);
    persistCurrentDraft();
    updateMentionAutocomplete();
    updateNotifyBar();
    renderKitchenBarUI();
  });
  $('postChannelSelect').addEventListener('change', () => {
    state.rosterAddSectionOpen = false;
    state.rosterOfflineSectionOpen = false;
    updateNotifyBar();
    loadReachability().catch(() => {});
    loadChannelMembers().catch(() => {});
  });

  // Inline Composer Kitchen Bar interactions
  $('kitchenBar').addEventListener('change', async (e) => {
    const wtSel = e.target.closest('[data-channel-worktree-select]');
    if (wtSel) {
      const val = wtSel.value;
      const ch = composerChannel();
      if (val === '__new__') {
        lastKitchenBarHtml = null;
        renderKitchenBarUI();
        openNewWorktreeQuickDialog();
        return;
      }
      try {
        if (!val) {
          await api(`/api/channels/${encodeURIComponent(ch)}/worktree`, { method: 'DELETE' });
          delete state.channelWorktrees[ch];
          showToast(`#${channelLabel(ch)} switched to main workspace`, 'info', 2200);
        } else {
          const wt = (state.worktrees || []).find((w) => String(w.id || w.slug || w.branch) === val);
          await api(`/api/channels/${encodeURIComponent(ch)}/worktree`, {
            method: 'PUT',
            body: JSON.stringify({
              workspace_id: state.workspaceId,
              worktree_id: val,
              worktree_path: wt?.path || '',
              branch: wt?.branch || '',
            }),
          });
          state.channelWorktrees[ch] = { worktree_id: val, worktree_path: wt?.path || '', branch: wt?.branch || val };
          showToast(`Bound #${channelLabel(ch)} to worktree ${wt?.branch || val}`, 'success', 2200);
        }
        await loadGitStatus();
        renderChannels();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        lastKitchenBarHtml = null;
        renderKitchenBarUI();
      }
      return;
    }
    const selChef = e.target.closest('[data-kitchen-select]');
    if (selChef) {
      state.selectedChefId = selChef.value;
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
      return;
    }
    const fieldSel = e.target.closest('[data-kitchen-field]');
    if (!fieldSel) return;
    const chefId = fieldSel.dataset.chefId;
    const field = fieldSel.dataset.kitchenField;
    const val = fieldSel.value;
    if (field === 'approvalMode' && val === 'yolo') {
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
      showToast(`Confirm Timed YOLO for @${chefId} in the agent dialog.`, 'info', 4000);
      await openAgentsModal(chefId);
      return;
    }
    try {
      await patchManagedAgent(chefId, { [field]: val });
      showToast(`@${chefId} · ${field} updated`, 'success', 2200);
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
    } catch (err) {
      showToast(err.message, 'error');
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
    }
  });

  $('kitchenBar').addEventListener('click', async (e) => {
    if (e.target.closest('[data-dismiss-kitchen-discovery]')) {
      try {
        localStorage.setItem('ahub_kitchen_discovery_dismissed', '1');
      } catch {
        /* ignore */
      }
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
      return;
    }
    const openAll = e.target.closest('[data-open-agents]');
    if (openAll) return openAgentsModal();
    const openUsage = e.target.closest('[data-open-usage]');
    if (openUsage) return openUsageDialog();
    const quickAdd = e.target.closest('[data-quick-add-provider]');
    if (quickAdd) return openAgentsModal(null, quickAdd.dataset.quickAddProvider);
    const inspectBtn = e.target.closest('[data-inspect-agent]');
    if (inspectBtn) return openKitchenInspector(inspectBtn.dataset.inspectAgent);
    const planBtn = e.target.closest('[data-toggle-plan-mode]');
    if (planBtn) {
      const ch = composerChannel();
      const next = !state.planModeByChannel[ch];
      state.planModeByChannel[ch] = next;
      const chefId = planBtn.dataset.togglePlanMode;
      setChannelOverrides(chefId, ch, { planMode: next, approvalMode: next ? 'plan' : 'ask' }).catch(() => {});
      showToast(next ? 'Plan mode (read-only) enabled for this room' : 'Build mode enabled for this room', 'info', 2000);
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
      return;
    }
    const compactBtn = e.target.closest('[data-compact-agent]');
    if (compactBtn) {
      const aid = compactBtn.dataset.compactAgent;
      try {
        await compactAgentSession(aid, composerChannel());
        showToast(`Compacted context for @${aid}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const resetBtn = e.target.closest('[data-kitchen-reset]');
    if (resetBtn) {
      try {
        await resetManagedAgent(resetBtn.dataset.kitchenReset);
        showToast(`@${resetBtn.dataset.kitchenReset} will start a fresh session`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const stopBtn = e.target.closest('[data-kitchen-stop]');
    if (stopBtn) {
      try {
        await interruptManagedAgent(stopBtn.dataset.kitchenStop);
        showToast(`Interrupting @${stopBtn.dataset.kitchenStop}…`, 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  // Agent Kitchen Inspector Drawer interactions
  $('kitchenBody').addEventListener('click', async (e) => {
    const openFileBtn = e.target.closest('[data-open-file]');
    if (openFileBtn) {
      if (e.shiftKey) return copyToClipboard(openFileBtn.dataset.openFile, `Copied ${openFileBtn.dataset.openFile}`);
      return openFileInEditor(openFileBtn.dataset.openFile);
    }
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) return copyToClipboard(copyBtn.dataset.copyText, 'Copied');
    const mentionBtn = e.target.closest('[data-insert-mention]');
    if (mentionBtn) {
      switchView('chat');
      const box = $('msgInput');
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${mentionBtn.dataset.insertMention} `;
      box.focus();
      updateNotifyBar();
      renderKitchenBarUI();
      closeMobileDrawers();
      return;
    }
    const cfgBtn = e.target.closest('[data-config-agent]');
    if (cfgBtn) return openAgentsModal(cfgBtn.dataset.configAgent);
    const removeChBtn = e.target.closest('[data-remove-agent-channel]');
    if (removeChBtn) {
      if (!armDestructiveButton(removeChBtn)) return;
      try {
        await removeExternalAgent(removeChBtn.dataset.removeAgentChannel, removeChBtn.dataset.channel || null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const restoreChBtn = e.target.closest('[data-restore-agent-channel]');
    if (restoreChBtn) {
      try {
        await restoreExternalAgent(restoreChBtn.dataset.restoreAgentChannel, restoreChBtn.dataset.channel || null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const removeHubBtn = e.target.closest('[data-remove-agent]');
    if (removeHubBtn) {
      if (!armDestructiveButton(removeHubBtn)) return;
      try {
        await removeExternalAgent(removeHubBtn.dataset.removeAgent, null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const restoreHubBtn = e.target.closest('[data-restore-agent]');
    if (restoreHubBtn) {
      try {
        await restoreExternalAgent(restoreHubBtn.dataset.restoreAgent, null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const resetBtn = e.target.closest('[data-kitchen-reset]');
    if (resetBtn) {
      try {
        await resetManagedAgent(resetBtn.dataset.kitchenReset);
        showToast(`@${resetBtn.dataset.kitchenReset} will start a fresh session`, 'success');
        openKitchenInspector(resetBtn.dataset.kitchenReset);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const stopBtn = e.target.closest('[data-kitchen-stop]');
    if (stopBtn) {
      try {
        await interruptManagedAgent(stopBtn.dataset.kitchenStop);
        showToast(`Interrupting @${stopBtn.dataset.kitchenStop}…`, 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const enableMcpBtn = e.target.closest('[data-enable-user-mcp]');
    if (enableMcpBtn) {
      const aid = enableMcpBtn.dataset.enableUserMcp;
      enableMcpBtn.disabled = true;
      try {
        await patchManagedAgent(aid, { inheritUserMcp: true });
        showToast(`Enabled user MCP inheritance for @${aid}`, 'success', 2600);
        await openKitchenInspector(aid);
      } catch (err) {
        showToast(err.message, 'error');
        if (enableMcpBtn.isConnected) enableMcpBtn.disabled = false;
      }
      return;
    }
    const retryRunBtn = e.target.closest('[data-inspector-retry-run]');
    if (retryRunBtn) {
      const runId = retryRunBtn.dataset.inspectorRetryRun;
      retryRunBtn.disabled = true;
      try {
        await retryFailedRun(runId);
        if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId);
      } catch (err) {
        showToast(err.message, 'error');
        if (retryRunBtn.isConnected) retryRunBtn.disabled = false;
      }
      return;
    }
    const diffBtn = e.target.closest('[data-view-run-diff]');
    if (diffBtn) {
      const runId = diffBtn.dataset.viewRunDiff;
      if (state.inspectedData.diffRunId === runId) {
        state.inspectedData.diffRunId = null;
        state.inspectedData.diff = null;
        renderKitchenInspectorUI();
        return;
      }
      try {
        const res = await api(`/api/runner/runs/${encodeURIComponent(runId)}/diff`);
        state.inspectedData.diffRunId = runId;
        state.inspectedData.diff = res.diff || { files: [], added: 0, deleted: 0, patch: '' };
        renderKitchenInspectorUI();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const revertBtn = e.target.closest('[data-revert-run-diff]');
    if (revertBtn) {
      const runId = revertBtn.dataset.revertRunDiff;
      if (!window.confirm('Dry-run check and reverse-apply this run’s patch with git apply --reverse? Conflicting edits will not be overwritten.')) {
        return;
      }
      revertBtn.disabled = true;
      try {
        const res = await api(`/api/runner/runs/${encodeURIComponent(runId)}/revert`, {
          method: 'POST',
          body: JSON.stringify({ confirm: true }),
        });
        if (res.diff) state.inspectedData.diff = res.diff;
        showToast('Run diff reverted cleanly', 'success', 2600);
        renderKitchenInspectorUI();
      } catch (err) {
        showToast(err.message, 'error');
        if (revertBtn.isConnected) revertBtn.disabled = false;
      }
      return;
    }
    const outBtn = e.target.closest('[data-view-run-output]');
    if (outBtn) {
      const runId = outBtn.dataset.viewRunOutput;
      if (state.inspectedData.outputRunId === runId) {
        state.inspectedData.outputRunId = null;
        state.inspectedData.output = null;
        renderKitchenInspectorUI();
        return;
      }
      try {
        const res = await api(`/api/runner/runs/${encodeURIComponent(runId)}/output`);
        state.inspectedData.outputRunId = runId;
        state.inspectedData.output = res.output || { chunks: [], truncated: false };
        renderKitchenInspectorUI();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-seq]');
    if (jumpBtn) {
      switchView('chat');
      jumpToMessage(Number(jumpBtn.dataset.jumpSeq));
      return;
    }
    const delRuleBtn = e.target.closest('[data-delete-rule]');
    if (delRuleBtn) {
      const ruleId = delRuleBtn.dataset.deleteRule;
      try {
        await api(`/api/runner/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
        state.inspectedData.rules = (state.inspectedData.rules || []).filter((r) => r.id !== ruleId);
        showToast('Approval rule revoked', 'info', 2200);
        renderKitchenInspectorUI();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const claimBtn = e.target.closest('[data-board-claim-status]');
    if (claimBtn) {
      try {
        await api('/api/claims/release', {
          method: 'POST',
          body: JSON.stringify({ scope_key: claimBtn.dataset.key, status: claimBtn.dataset.boardClaimStatus }),
        });
        showToast(`Scope marked ${claimBtn.dataset.boardClaimStatus}`, 'success');
        if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  $('kitchenBody').addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-kitchen-mem-form]');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.kitchenMemForm;
    const input = form.querySelector('input[name="note"]');
    const content = input?.value?.trim();
    if (!content) return;
    try {
      await api(`/api/runner/agents/${encodeURIComponent(id)}/memory`, {
        method: 'POST',
        body: JSON.stringify({ content, scope: 'private' }),
      });
      input.value = '';
      showToast(`Saved note for @${id}`, 'success');
      openKitchenInspector(id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Command Board interactions
  $('viewBoard').addEventListener('click', async (e) => {
    const pauseBtn = e.target.closest('[data-board-pause]');
    if (pauseBtn) {
      try {
        await togglePauseRunners(true);
        showToast('All managed runners paused (queues preserved)', 'info');
        renderBoard();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const resumeBtn = e.target.closest('[data-board-resume]');
    if (resumeBtn) {
      try {
        await togglePauseRunners(false);
        showToast('Resumed managed runners', 'success');
        renderBoard();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const openAgents = e.target.closest('[data-open-agents]');
    if (openAgents) return openAgentsModal();
    const inspectBtn = e.target.closest('[data-inspect-agent]');
    if (inspectBtn) return openKitchenInspector(inspectBtn.dataset.inspectAgent);
    const approvalBtn = e.target.closest('[data-board-jump-approval]');
    if (approvalBtn) return jumpToApprovalById(approvalBtn.dataset.boardJumpApproval);
    const stopBtn = e.target.closest('[data-kitchen-stop]');
    if (stopBtn) {
      try {
        await interruptManagedAgent(stopBtn.dataset.kitchenStop);
        showToast(`Interrupting @${stopBtn.dataset.kitchenStop}…`, 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const pingBtn = e.target.closest('[data-board-ping]');
    if (pingBtn) {
      switchView('chat');
      const box = $('msgInput');
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${pingBtn.dataset.boardPing} `;
      box.focus();
      updateNotifyBar();
      renderKitchenBarUI();
      return;
    }
    const goChat = e.target.closest('[data-board-go-chat]');
    if (goChat) {
      state.channel = goChat.dataset.boardGoChat;
      switchView('chat');
      loadMessages();
      return;
    }
    const jumpMsg = e.target.closest('[data-board-jump-msg]');
    if (jumpMsg) {
      const ch = jumpMsg.dataset.boardCh;
      const seq = Number(jumpMsg.dataset.boardJumpMsg);
      if (ch && ch !== state.channel) {
        state.channel = ch;
        switchView('chat');
        await loadMessages();
      } else {
        switchView('chat');
      }
      jumpToMessage(seq);
      return;
    }
    const ackBtn = e.target.closest('[data-board-ack]');
    if (ackBtn) {
      try {
        await api(`/api/messages/${ackBtn.dataset.boardAck}/reactions`, {
          method: 'POST',
          body: JSON.stringify({ agent: state.currentSender, reaction: 'ack' }),
        });
        showToast(`Acknowledged #${ackBtn.dataset.boardAck}`, 'success', 1800);
        loadBoardData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const claimBtn = e.target.closest('[data-board-claim-status]');
    if (claimBtn) {
      try {
        await api('/api/claims/release', {
          method: 'POST',
          body: JSON.stringify({ scope_key: claimBtn.dataset.key, status: claimBtn.dataset.boardClaimStatus }),
        });
        showToast(`Scope marked ${claimBtn.dataset.boardClaimStatus}`, 'success');
        await Promise.all([loadBoardData(), loadOverview()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const toggleJobForm = e.target.closest('[data-board-toggle-job-form]');
    if (toggleJobForm) {
      state.boardJobFormOpen = toggleJobForm.dataset.boardToggleJobForm === '1';
      renderBoard();
      return;
    }
    const jobLogsBtn = e.target.closest('[data-job-logs]');
    if (jobLogsBtn) {
      const jid = jobLogsBtn.dataset.jobLogs;
      if (state.boardJobLogsId === jid) {
        state.boardJobLogsId = null;
        state.boardJobLogs = null;
        renderBoard();
      } else {
        try {
          const data = await api(`/api/runner/jobs/${encodeURIComponent(jid)}/logs`);
          state.boardJobLogsId = jid;
          state.boardJobLogs = data.logs || [];
          renderBoard();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
      return;
    }
    const jobActBtn = e.target.closest('[data-job-action]');
    if (jobActBtn) {
      const act = jobActBtn.dataset.jobAction;
      const jid = jobActBtn.dataset.jobId;
      try {
        if (act === 'delete') {
          await api(`/api/runner/jobs/${encodeURIComponent(jid)}`, { method: 'DELETE' });
          if (state.boardJobLogsId === jid) {
            state.boardJobLogsId = null;
            state.boardJobLogs = null;
          }
          showToast('Background job deleted', 'info');
        } else {
          await api(`/api/runner/jobs/${encodeURIComponent(jid)}/${encodeURIComponent(act)}`, { method: 'POST', body: '{}' });
          showToast(`Job ${act} requested`, 'success');
        }
        await loadBoardData();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const actionBtn = e.target.closest('[data-board-action]');
    if (actionBtn) {
      const act = actionBtn.dataset.boardAction;
      if (act === 'claim') {
        switchView('claims');
        $('newClaimForm').classList.remove('hidden');
        $('claimTargetInput').focus();
      } else if (act === 'memory') {
        openMemoryDialog();
      } else if (act === 'refresh') {
        loadBoardData();
      }
    }
  });
  $('viewBoard').addEventListener('submit', async (e) => {
    const form = e.target.closest('#boardJobForm');
    if (!form) return;
    e.preventDefault();
    const fd = new FormData(form);
    const argsRaw = String(fd.get('args') || '').trim();
    try {
      await api('/api/runner/jobs', {
        method: 'POST',
        body: JSON.stringify({
          name: String(fd.get('name') || '').trim(),
          command: String(fd.get('command') || '').trim(),
          args: argsRaw ? argsRaw.split(/\s+/) : [],
          cwd: String(fd.get('cwd') || '').trim(),
          restart_policy: String(fd.get('restart_policy') || 'on-failure'),
          interval_sec: Number(fd.get('interval_sec') || 0),
          auto_start: form.querySelector('[name="auto_start"]')?.checked === true,
          start: form.querySelector('[name="start"]')?.checked === true,
        }),
      });
      state.boardJobFormOpen = false;
      showToast('Supervised background job created', 'success');
      await loadBoardData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('notifyBar').addEventListener('click', async (e) => {
    const blindToggleBtn = e.target.closest('[data-toggle-blind-compose]');
    if (blindToggleBtn) {
      state.blindCompose = !state.blindCompose;
      updateNotifyBar();
      $('msgInput')?.focus();
      return;
    }
    const addBtn = e.target.closest('[data-add-agent]');
    if (addBtn) {
      await setChannelMember(addBtn.dataset.addAgent, 'add', addBtn.dataset.addChannel || composerChannel(), { triggerBtn: addBtn });
      $('msgInput')?.focus();
      return;
    }
    const openRosterBtn = e.target.closest('[data-open-room-roster]');
    if (openRosterBtn) {
      openRoomRoster({ expandAdd: openRosterBtn.dataset.openRoomRoster === 'add' });
      return;
    }
    const btn = e.target.closest('[data-fix-token]');
    if (!btn) return;
    const box = $('msgInput');
    const token = btn.dataset.fixToken;
    const idx = box.value.toLowerCase().indexOf(token.toLowerCase());
    if (idx >= 0) {
      const to = btn.dataset.fixTo;
      box.value = (box.value.slice(0, idx) + to + box.value.slice(idx + token.length)).replace(/ {2,}/g, ' ');
    }
    box.focus();
    updateNotifyBar();
  });
  $('composerOptionsBtn').addEventListener('click', () => setComposerOptionsOpen($('composerOptions').classList.contains('hidden')));
  function mentionParticipant(e) {
    const btn = e.target.closest('[data-insert-mention]');
    if (!btn) return;
    const box = $('msgInput');
    box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${btn.dataset.insertMention} `;
    box.focus();
    syncComposerRows(box, 2, 8);
    persistCurrentDraft();
    updateNotifyBar();
    renderKitchenBarUI();
    closeMobileDrawers();
  }
  $('autoWakeMasterToggle')?.addEventListener('change', async (e) => {
    await updateAutoWakeConfig({ enabled: Boolean(e.target.checked) });
  });
  $('roomRestrictedToggle')?.addEventListener('change', async (e) => {
    await setChannelRestrictedPolicy(Boolean(e.target.checked), composerChannel());
  });
  $('rosterOnlyOnlineBtn')?.addEventListener('click', async (e) => {
    await setChannelOnlyOnline(composerChannel(), { triggerBtn: e.currentTarget });
  });
  $('rosterKickOfflineBtn')?.addEventListener('click', async (e) => {
    await kickOfflineChannelMembers(composerChannel(), { triggerBtn: e.currentTarget });
  });
  $('roomAddAiBtn')?.addEventListener('click', () => {
    const details = $('rosterAddSection');
    if (details) {
      state.rosterAddSectionOpen = true;
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const firstAdd = details.querySelector('[data-add-agent]');
      if (firstAdd) firstAdd.focus({ preventScroll: true });
      return;
    }
    openAgentsModal();
  });
  $('rosterList').addEventListener('change', async (e) => {
    const toggle = e.target.closest('[data-toggle-agent-autowake]');
    if (!toggle) return;
    const aid = toggle.dataset.toggleAgentAutowake;
    if (!aid) return;
    lastRosterHtml = null;
    const nextPer = { ...(state.autoWakePerAgent || {}), [aid]: Boolean(toggle.checked) };
    await updateAutoWakeConfig({ per_agent: nextPer });
  });
  $('rosterList').addEventListener('click', async (e) => {
    const addSummary = e.target.closest('#rosterAddSection > summary');
    if (addSummary) {
      const details = $('rosterAddSection');
      if (details) {
        state.rosterAddSectionOpen = !details.open;
        lastRosterHtml = null;
      }
      return;
    }
    const offlineSummary = e.target.closest('#rosterOfflineSection > summary');
    if (offlineSummary) {
      const details = $('rosterOfflineSection');
      if (details) {
        state.rosterOfflineSectionOpen = !details.open;
        lastRosterHtml = null;
      }
      return;
    }
    const kickOfflineBtn = e.target.closest('[data-kick-offline]');
    if (kickOfflineBtn) {
      await kickOfflineChannelMembers(composerChannel(), { triggerBtn: kickOfflineBtn });
      return;
    }
    const cleanupGhostsBtn = e.target.closest('[data-cleanup-ghosts]');
    if (cleanupGhostsBtn) {
      const managedMap = managedAgentStates();
      const defaultHuman = state.publicConfig.defaultHuman || 'human';
      const reachAgents = Array.isArray(state.reachability?.agents) ? state.reachability.agents : [];
      const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
      const ghosts = state.agents.filter((a) => {
        if (!a || a.id === defaultHuman || a.id === 'system') return false;
        if (a.metadata?.managed || managedMap[a.id] || a.metadata?.removed_at || a.metadata?.retired_at) return false;
        const r = reachById.get(String(a.id).toLowerCase());
        if (r && (r.state === 'listening' || r.state === 'push')) return false;
        return !a.status || a.status === 'offline';
      });
      if (!ghosts.length) {
        showToast('No stale offline ghost agents to remove.', 'info', 2200);
        return;
      }
      const names = ghosts.slice(0, 6).map((a) => `@${a.id}`).join(', ') + (ghosts.length > 6 ? ` +${ghosts.length - 6} more` : '');
      if (!window.confirm(`Remove ${ghosts.length} stale offline external ${ghosts.length === 1 ? 'agent' : 'agents'} (${names}) from Hub? You can restore them later from Retired/Removed.`)) {
        return;
      }
      cleanupGhostsBtn.disabled = true;
      try {
        let removed = 0;
        for (const g of ghosts) {
          await api(`/api/agents/${encodeURIComponent(g.id)}`, { method: 'DELETE' });
          removed++;
        }
        await loadOverview();
        await loadReachability().catch(() => {});
        showToast(`Cleaned up ${removed} offline ghost ${removed === 1 ? 'agent' : 'agents'}`, 'success', 2800);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (cleanupGhostsBtn.isConnected) cleanupGhostsBtn.disabled = false;
      }
      return;
    }
    const kickBtn = e.target.closest('[data-kick-agent]');
    if (kickBtn) {
      await setChannelMember(kickBtn.dataset.kickAgent, 'kick', composerChannel(), { triggerBtn: kickBtn });
      return;
    }
    const addBtn = e.target.closest('[data-add-agent]');
    if (addBtn) {
      await setChannelMember(addBtn.dataset.addAgent, 'add', composerChannel(), { triggerBtn: addBtn });
      return;
    }
    const delRunnerBtn = e.target.closest('[data-delete-runner]');
    if (delRunnerBtn) {
      if (!armDestructiveButton(delRunnerBtn)) return;
      await deleteManagedRunner(delRunnerBtn.dataset.deleteRunner, { triggerBtn: delRunnerBtn });
      return;
    }
    const wakeBtn = e.target.closest('[data-wake-agent]');
    if (wakeBtn) {
      await wakeAgentNow(wakeBtn.dataset.wakeAgent, { channel: composerChannel(), triggerBtn: wakeBtn });
      return;
    }
    const rosterAction = e.target.closest('[data-roster-action]');
    if (rosterAction) {
      closeMobileDrawers();
      if (rosterAction.dataset.rosterAction === 'connect') openConnectDialog();
      else if (rosterAction.dataset.rosterAction === 'agents') openAgentsModal();
      return;
    }
    const inspectBtn = e.target.closest('[data-inspect-agent]');
    if (inspectBtn) {
      openKitchenInspector(inspectBtn.dataset.inspectAgent);
      return;
    }
    const removeBtn = e.target.closest('[data-remove-agent]');
    if (removeBtn) {
      if (!armDestructiveButton(removeBtn)) return;
      try {
        await removeExternalAgent(removeBtn.dataset.removeAgent, null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const restoreBtn = e.target.closest('[data-restore-agent]');
    if (restoreBtn) {
      try {
        await restoreExternalAgent(restoreBtn.dataset.restoreAgent, null);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    mentionParticipant(e);
  });
  $('roomParticipants').addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-open-room-roster]');
    if (openBtn) {
      openRoomRoster({
        expandOffline: openBtn.dataset.openRoomRoster === 'offline',
        expandAdd: openBtn.dataset.openRoomRoster === 'add',
      });
      return;
    }
    mentionParticipant(e);
  });
  $('msgInput').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // IME composition owns these keys
    const combinedMentions = [
      ...(state.mentionMatches || []).map((m) => ({ kind: 'agent', value: m.id })),
      ...(state.fileMentionMatches || []).map((f) => ({ kind: 'file', value: typeof f === 'string' ? f : f.path })),
    ];
    const activeList = state.popupMode === 'slash' ? state.slashMatches : combinedMentions;
    if (!$('mentionPopup').classList.contains('hidden') && activeList.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.mentionIdx = (state.mentionIdx + 1) % activeList.length;
        if (state.popupMode === 'slash') updateMentionAutocomplete();
        else renderMentionAndFilePopup();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.mentionIdx = (state.mentionIdx - 1 + activeList.length) % activeList.length;
        if (state.popupMode === 'slash') updateMentionAutocomplete();
        else renderMentionAndFilePopup();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (state.popupMode === 'slash') {
          const picked = state.slashMatches[state.mentionIdx];
          if (e.key === 'Enter' && picked?.zeroArg) {
            $('msgInput').value = picked.title;
            hideMentionPopup();
            sendCurrentMessage();
            return;
          }
          insertSlashCompletion(picked.insert);
        } else {
          const picked = combinedMentions[state.mentionIdx];
          if (picked?.kind === 'file') insertFileCompletion(picked.value);
          else if (picked) insertMentionCompletion(picked.value);
        }
        return;
      }
      if (e.key === 'Escape') {
        hideMentionPopup();
        return;
      }
    }
    // Tab on empty composer toggles Plan ↔ Build in Full mode
    if (
      e.key === 'Tab' &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      state.uiMode !== 'simple' &&
      !$('msgInput').value.trim() &&
      $('mentionPopup').classList.contains('hidden')
    ) {
      const ch = composerChannel();
      const chef = resolveActiveChef('', { selectedChefId: state.selectedChefId, managedAgents: runnerSnapshot().agents });
      if (chef) {
        e.preventDefault();
        const next = !state.planModeByChannel[ch];
        state.planModeByChannel[ch] = next;
        setChannelOverrides(chef.config.id, ch, { planMode: next, approvalMode: next ? 'plan' : 'ask' }).catch(() => {});
        showToast(next ? 'Plan mode (read-only)' : 'Build mode', 'info', 1600);
        lastKitchenBarHtml = null;
        renderKitchenBarUI();
        return;
      }
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const box = $('msgInput');
      if (!box.value && $('mentionPopup').classList.contains('hidden')) {
        const lastSeq = findLastEditableSeq(state.messages, state.currentSender || state.publicConfig.defaultHuman);
        if (lastSeq != null) {
          e.preventDefault();
          state.editingSeq = lastSeq;
          renderMessages({ stickToBottom: false });
          const ta = $('messageList').querySelector(`[data-edit-textarea="${lastSeq}"]`);
          if (ta) {
            ta.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
          return;
        }
      }
    }
    if (isSendKey(e)) {
      e.preventDefault();
      sendCurrentMessage();
    }
  });

  // Claims View CRUD + List/Kanban/Worktrees toggle
  $('claimStatusFilter').addEventListener('change', loadClaims);
  $('claimProjectFilter').addEventListener('change', loadClaims);
  $('claimViewListBtn')?.addEventListener('click', () => setClaimsViewMode('list'));
  $('claimViewKanbanBtn')?.addEventListener('click', () => setClaimsViewMode('kanban'));
  $('claimViewWorktreesBtn')?.addEventListener('click', () => setClaimsViewMode('worktrees'));
  $('refreshWorktreesBtn')?.addEventListener('click', () => loadWorktrees());
  $('toggleWorktreeFormBtn')?.addEventListener('click', () => {
    $('newWorktreeForm')?.classList.toggle('hidden');
    if (!$('newWorktreeForm')?.classList.contains('hidden')) $('wtAgentInput')?.focus();
  });
  $('cancelWorktreeFormBtn')?.addEventListener('click', () => {
    $('newWorktreeForm')?.classList.add('hidden');
  });
  $('newWorktreeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const agent = ($('wtAgentInput')?.value || '').trim().replace(/^@/, '');
    const slug = ($('wtSlugInput')?.value || '').trim();
    const base_branch = ($('wtBaseBranchInput')?.value || '').trim();
    if (!agent || !slug) return;
    const submitBtn = $('wtSubmitBtn');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api('/api/worktrees', {
        method: 'POST',
        body: JSON.stringify({
          agent,
          slug,
          ...(base_branch ? { base_branch } : {}),
          workspace_id: state.workspaceId || 'default',
        }),
      });
      $('newWorktreeForm').reset();
      $('newWorktreeForm').classList.add('hidden');
      state.worktreeConflict = null;
      showToast(`Worktree created for @${agent} (${slug})`, 'success');
      await loadWorktrees();
    } catch (err) {
      showToast(err.message, 'error', 4200);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  $('toggleClaimFormBtn').addEventListener('click', () => {
    $('newClaimForm').classList.toggle('hidden');
    $('claimConflictBanner').classList.add('hidden');
    if (!$('newClaimForm').classList.contains('hidden')) $('claimTargetInput').focus();
  });
  $('cancelClaimFormBtn').addEventListener('click', () => {
    $('newClaimForm').classList.add('hidden');
    $('claimConflictBanner').classList.add('hidden');
  });

  async function submitClaim(force = false) {
    const target = $('claimTargetInput').value.trim();
    if (!target) return;
    const ttlRaw = $('claimTtlInput').value.trim();
    const paths = ($('claimPathsInput')?.value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const depends_on = ($('claimDependsInput')?.value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await api('/api/claims', {
      method: 'POST',
      allowConflict: true,
      body: JSON.stringify({
        project: $('claimProjectInput').value.trim(),
        workspace_id: state.workspaceId || 'default',
        target,
        owner: $('claimOwnerSelect').value,
        summary: $('claimSummaryInput').value.trim(),
        ttl_minutes: ttlRaw ? Number(ttlRaw) : null,
        paths,
        depends_on,
        force,
      }),
    });
    if (res.status === 409 && res.data?.conflict) {
      const overlaps = Array.isArray(res.data.overlapping_paths) && res.data.overlapping_paths.length
        ? ` (overlap: ${res.data.overlapping_paths.join(', ')})`
        : '';
      $('claimConflictText').textContent = `${res.data.message || 'Scope is already claimed by another agent.'}${overlaps}`;
      $('claimConflictBanner').classList.remove('hidden');
      return;
    }
    $('claimTargetInput').value = '';
    $('claimSummaryInput').value = '';
    $('claimTtlInput').value = '';
    if ($('claimPathsInput')) $('claimPathsInput').value = '';
    if ($('claimDependsInput')) $('claimDependsInput').value = '';
    $('claimConflictBanner').classList.add('hidden');
    $('newClaimForm').classList.add('hidden');
    showToast('Scope claimed', 'success');
    await Promise.all([loadClaims(), loadOverview()]);
  }

  $('newClaimForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await submitClaim(false);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('forceClaimBtn').addEventListener('click', async () => {
    try {
      await submitClaim(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('claimsList').addEventListener('click', async (e) => {
    if (e.target.closest('[data-empty-action="claim-scope"]')) {
      $('newClaimForm').classList.remove('hidden');
      $('claimConflictBanner').classList.add('hidden');
      $('claimTargetInput').focus();
      return;
    }
    if (e.target.closest('[data-empty-action="edit-workspace"]')) {
      openWorkspaceDialog('edit');
      return;
    }
    if (e.target.closest('[data-empty-action="new-worktree"]')) {
      $('newWorktreeForm')?.classList.remove('hidden');
      $('wtAgentInput')?.focus();
      return;
    }
    const copyPathBtn = e.target.closest('[data-copy-text]');
    if (copyPathBtn) {
      await copyToClipboard(copyPathBtn.dataset.copyText, `Copied ${copyPathBtn.dataset.copyText}`);
      return;
    }
    const wtDiffBtn = e.target.closest('[data-wt-diff]');
    if (wtDiffBtn) {
      const id = wtDiffBtn.dataset.wtDiff;
      if (state.selectedWorktreeDiffId === id) {
        state.selectedWorktreeDiffId = null;
        state.selectedWorktreeDiff = null;
        renderClaims();
        return;
      }
      wtDiffBtn.disabled = true;
      try {
        const wsQs = encodeURIComponent(state.workspaceId || 'default');
        const res = await api(`/api/worktrees/${encodeURIComponent(id)}/diff?workspace_id=${wsQs}`);
        state.selectedWorktreeDiffId = id;
        state.selectedWorktreeDiff = res;
        renderClaims();
      } catch (err) {
        showToast(err.message, 'error');
        if (wtDiffBtn.isConnected) wtDiffBtn.disabled = false;
      }
      return;
    }
    const wtMergeBtn = e.target.closest('[data-wt-merge]');
    if (wtMergeBtn) {
      const id = wtMergeBtn.dataset.wtMerge;
      wtMergeBtn.disabled = true;
      state.worktreeConflict = null;
      try {
        const res = await api(`/api/worktrees/${encodeURIComponent(id)}/merge`, {
          method: 'POST',
          allowConflict: true,
          body: JSON.stringify({
            workspace_id: state.workspaceId || 'default',
            strategy: 'merge',
            remove_after: false,
          }),
        });
        if (res.status === 409 || res.data?.conflict) {
          const msg = res.data?.error || `Merge conflict on worktree "${id}" — main branch aborted cleanly via git merge --abort.`;
          state.worktreeConflict = { id, message: msg };
          showToast(msg, 'error', 5500);
          renderClaims();
          return;
        }
        showToast(`Merged worktree "${id}" cleanly`, 'success', 3000);
        await loadWorktrees();
      } catch (err) {
        showToast(err.message, 'error', 4200);
        if (wtMergeBtn.isConnected) wtMergeBtn.disabled = false;
      }
      return;
    }
    const wtRemBtn = e.target.closest('[data-wt-remove]');
    if (wtRemBtn) {
      if (!armDestructiveButton(wtRemBtn)) return;
      const id = wtRemBtn.dataset.wtRemove;
      const wsQs = encodeURIComponent(state.workspaceId || 'default');
      try {
        await api(`/api/worktrees/${encodeURIComponent(id)}?workspace_id=${wsQs}&force=false`, { method: 'DELETE' });
        if (state.selectedWorktreeDiffId === id) {
          state.selectedWorktreeDiffId = null;
          state.selectedWorktreeDiff = null;
        }
        if (state.worktreeConflict?.id === id) state.worktreeConflict = null;
        showToast(`Worktree "${id}" removed`, 'info', 2500);
        await loadWorktrees();
      } catch (err) {
        if (err.status === 409 || /dirty|unmerged|modified/i.test(err.message || '')) {
          if (window.confirm(`${err.message}\n\nForce-remove worktree "${id}" and discard uncommitted changes?`)) {
            try {
              await api(`/api/worktrees/${encodeURIComponent(id)}?workspace_id=${wsQs}&force=true`, { method: 'DELETE' });
              if (state.selectedWorktreeDiffId === id) {
                state.selectedWorktreeDiffId = null;
                state.selectedWorktreeDiff = null;
              }
              showToast(`Worktree "${id}" force-removed`, 'info', 2500);
              await loadWorktrees();
            } catch (forceErr) {
              showToast(forceErr.message, 'error');
            }
          }
        } else {
          showToast(err.message, 'error');
        }
      }
      return;
    }
    if (e.target.closest('[data-expand-released]')) {
      state.kanbanReleasedExpanded = !state.kanbanReleasedExpanded;
      renderClaims();
      return;
    }
    const runWtBtn = e.target.closest('[data-run-claim-worktree]');
    if (runWtBtn) {
      await handleRunClaimWorktree(runWtBtn.dataset.runClaimWorktree, runWtBtn);
      return;
    }
    const openWtDiffBtn = e.target.closest('[data-open-wt-diff]');
    if (openWtDiffBtn) {
      await handleOpenWorktreeDiffFromNeedsYou(openWtDiffBtn.dataset.openWtDiff);
      return;
    }
    const renewBtn = e.target.closest('[data-renew-claim]');
    if (renewBtn) {
      await renewClaimLease(renewBtn.dataset.renewClaim, renewBtn);
      return;
    }
    const statusBtn = e.target.closest('[data-claim-status]');
    if (statusBtn) {
      await moveClaimStatus(statusBtn.dataset.key, statusBtn.dataset.claimStatus);
      return;
    }
    const delBtn = e.target.closest('[data-delete-claim]');
    if (delBtn) {
      if (!armDestructiveButton(delBtn)) return;
      try {
        await api(`/api/claims/${delBtn.dataset.deleteClaim}`, { method: 'DELETE' });
        showToast('Scope deleted', 'info');
        await Promise.all([loadClaims(), loadOverview()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  // Kanban Drag-and-Drop + Alt+Arrow keyboard transitions
  const KANBAN_ORDER = ['active', 'blocked', 'done', 'released'];
  const clearKanbanDropTargets = () => {
    $('claimsList')?.querySelectorAll('.kanban-col.is-drop-target').forEach((c) => c.classList.remove('is-drop-target'));
  };
  $('claimsList').addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.kanban-card[data-scope-key]');
    if (!card) return;
    const key = card.dataset.scopeKey;
    state.draggingScopeKey = key;
    card.classList.add('is-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try {
        e.dataTransfer.setData('text/plain', key);
      } catch {
        /* ignore */
      }
    }
  });
  $('claimsList').addEventListener('dragend', () => {
    state.draggingScopeKey = null;
    $('claimsList')?.querySelectorAll('.kanban-card.is-dragging').forEach((c) => c.classList.remove('is-dragging'));
    clearKanbanDropTargets();
  });
  $('claimsList').addEventListener('dragover', (e) => {
    if (!state.draggingScopeKey) return;
    const col = e.target.closest?.('.kanban-col[data-kanban-col]');
    if (!col) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (!col.classList.contains('is-drop-target')) {
      clearKanbanDropTargets();
      col.classList.add('is-drop-target');
    }
  });
  $('claimsList').addEventListener('dragleave', (e) => {
    const col = e.target.closest?.('.kanban-col[data-kanban-col]');
    if (col && !col.contains(e.relatedTarget)) {
      col.classList.remove('is-drop-target');
    }
  });
  $('claimsList').addEventListener('drop', async (e) => {
    const col = e.target.closest?.('.kanban-col[data-kanban-col]');
    clearKanbanDropTargets();
    if (!col) return;
    const key = state.draggingScopeKey || e.dataTransfer?.getData('text/plain') || '';
    state.draggingScopeKey = null;
    if (!key) return;
    e.preventDefault();
    await moveClaimStatus(key, col.dataset.kanbanCol);
  });
  $('claimsList').addEventListener('keydown', async (e) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const card = e.target.closest?.('.kanban-card[data-scope-key]');
    if (!card) return;
    e.preventDefault();
    const cur = card.dataset.claimCurrentStatus || 'active';
    const curIdx = KANBAN_ORDER.indexOf(cur);
    const nextIdx = e.key === 'ArrowRight'
      ? Math.min(KANBAN_ORDER.length - 1, curIdx + 1)
      : Math.max(0, curIdx - 1);
    if (nextIdx === curIdx || nextIdx < 0) return;
    const key = card.dataset.scopeKey;
    await moveClaimStatus(key, KANBAN_ORDER[nextIdx]);
    const moved = $('claimsList')?.querySelector(`.kanban-card[data-scope-key="${CSS.escape(key)}"]`);
    if (moved) moved.focus();
  });

  // Ledger / Findings / Memory / Handoffs View CRUD & Sub-tabs
  $('viewFindings')?.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-ledger-tab]');
    if (tabBtn) {
      setLedgerTab(tabBtn.dataset.ledgerTab);
    }
  });
  $('ledgerAddMemoryBtn')?.addEventListener('click', () => openMemoryDialog());
  $('ledgerAddSecretBtn')?.addEventListener('click', () => {
    const form = $('newSecretForm');
    if (!form) return;
    const isHidden = form.classList.contains('hidden');
    if (isHidden) {
      form.reset();
      if ($('secretNameInput')) $('secretNameInput').readOnly = false;
      form.classList.remove('hidden');
      $('secretNameInput')?.focus();
    } else {
      form.reset();
      form.classList.add('hidden');
    }
  });
  $('cancelSecretFormBtn')?.addEventListener('click', () => {
    $('newSecretForm')?.reset();
    $('newSecretForm')?.classList.add('hidden');
  });
  $('newSecretForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = ($('secretNameInput')?.value || '').trim();
    const value = $('secretValueInput')?.value || '';
    const description = ($('secretDescInput')?.value || '').trim();
    const allowed_agents = ($('secretAllowedInput')?.value || '')
      .split(',')
      .map((s) => s.trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean);
    if (!name || !value) return;
    const btn = $('secretSubmitBtn');
    if (btn) btn.disabled = true;
    try {
      await api('/api/secrets', {
        method: 'POST',
        body: JSON.stringify({ name, value, description, allowed_agents }),
      });
      $('newSecretForm').reset();
      $('newSecretForm').classList.add('hidden');
      clearRevealedSecrets(name);
      showToast(`Secret "${name}" saved in OS Keychain`, 'success');
      await loadLedgerSecrets();
      loadAboutInfo().catch(() => {});
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('findingProjectFilter').addEventListener('change', loadFindings);
  $('findingKindFilter').addEventListener('change', loadFindings);
  $('findingStatusFilter').addEventListener('change', loadFindings);
  $('findingSeverityFilter').addEventListener('change', loadFindings);
  $('toggleFindingFormBtn').addEventListener('click', () => {
    const isHidden = $('newFindingForm').classList.contains('hidden');
    if (isHidden) {
      resetFindingForm();
      $('newFindingForm').classList.remove('hidden');
      $('findingTitleInput').focus();
    } else {
      resetFindingForm();
      $('newFindingForm').classList.add('hidden');
    }
  });
  $('cancelFindingFormBtn').addEventListener('click', () => {
    resetFindingForm();
    $('newFindingForm').classList.add('hidden');
  });

  $('newFindingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = $('findingEditIdInput')?.value?.trim() || '';
    const payload = {
      title: $('findingTitleInput').value.trim(),
      project: $('findingProjectInput').value.trim() || 'general',
      workspace_id: state.workspaceId || 'default',
      ext_id: $('findingExtIdInput').value.trim(),
      kind: $('findingKindInput').value,
      severity: $('findingSeverityInput').value,
      status: $('findingStatusInput').value,
      owner: $('findingOwnerSelect').value,
      summary: $('findingSummaryInput').value.trim(),
      references: $('findingRefsInput').value.trim(),
      tags: $('findingTagsInput')
        .value.split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      notes: $('findingNotesInput').value.trim(),
    };
    try {
      if (editId) {
        await api(`/api/findings/${encodeURIComponent(editId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast('Ledger entry updated', 'success');
      } else {
        await api('/api/findings', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('Ledger entry saved', 'success');
      }
      resetFindingForm();
      $('newFindingForm').classList.add('hidden');
      await loadFindings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('findingsList').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-finding-status-select]');
    if (!sel) return;
    try {
      await api(`/api/findings/${sel.dataset.findingStatusSelect}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: sel.value }),
      });
      showToast(`Status updated to ${sel.value}`, 'success', 2000);
      await loadFindings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('findingsList').addEventListener('click', async (e) => {
    const emptyAct = e.target.closest('[data-empty-action]');
    if (emptyAct) {
      const act = emptyAct.dataset.emptyAction;
      if (act === 'log-finding') {
        resetFindingForm();
        $('newFindingForm').classList.remove('hidden');
        $('findingTitleInput').focus();
      } else if (act === 'add-memory') {
        openMemoryDialog();
      } else if (act === 'add-secret') {
        $('newSecretForm')?.reset();
        $('newSecretForm')?.classList.remove('hidden');
        $('secretNameInput')?.focus();
      } else if (act === 'handoff-playbook') {
        launchPlaybook('parallel-feature-split');
      }
      return;
    }
    const revealBtn = e.target.closest('[data-reveal-secret]');
    if (revealBtn) {
      const name = revealBtn.dataset.revealSecret;
      revealBtn.disabled = true;
      try {
        const res = await api(`/api/secrets/${encodeURIComponent(name)}/reveal`, { method: 'POST', body: '{}' });
        clearRevealedSecrets(name);
        const timerId = setTimeout(() => {
          clearRevealedSecrets(name);
          if (state.view === 'findings' && state.ledgerTab === 'secrets') renderFindings();
        }, 15000);
        state.revealedSecrets.set(name, { value: String(res?.value ?? ''), timerId });
        renderFindings();
      } catch (err) {
        showToast(err.message, 'error');
        if (revealBtn.isConnected) revealBtn.disabled = false;
      }
      return;
    }
    const hideBtn = e.target.closest('[data-hide-secret]');
    if (hideBtn) {
      clearRevealedSecrets(hideBtn.dataset.hideSecret);
      renderFindings();
      return;
    }
    const copySecretBtn = e.target.closest('[data-copy-secret]');
    if (copySecretBtn) {
      const name = copySecretBtn.dataset.copySecret;
      const existing = state.revealedSecrets.get(name);
      if (existing && typeof existing.value === 'string') {
        await copyToClipboard(existing.value, `Copied secret "${name}"`);
        return;
      }
      copySecretBtn.disabled = true;
      try {
        const res = await api(`/api/secrets/${encodeURIComponent(name)}/reveal`, { method: 'POST', body: '{}' });
        await copyToClipboard(String(res?.value ?? ''), `Copied secret "${name}"`);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (copySecretBtn.isConnected) copySecretBtn.disabled = false;
      }
      return;
    }
    const editSecretBtn = e.target.closest('[data-edit-secret]');
    if (editSecretBtn) {
      const name = editSecretBtn.dataset.editSecret;
      const sec = state.ledgerSecrets.find((s) => s.name === name);
      if (!sec) return;
      $('secretNameInput').value = sec.name || '';
      $('secretValueInput').value = '';
      $('secretDescInput').value = sec.description || '';
      const rawAgents = Array.isArray(sec.allowed_agents) ? sec.allowed_agents.filter((a) => a && a !== '*') : [];
      $('secretAllowedInput').value = rawAgents.join(', ');
      $('newSecretForm')?.classList.remove('hidden');
      $('newSecretForm')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('secretValueInput')?.focus();
      return;
    }
    const delSecretBtn = e.target.closest('[data-delete-secret]');
    if (delSecretBtn) {
      if (!armDestructiveButton(delSecretBtn)) return;
      const name = delSecretBtn.dataset.deleteSecret;
      try {
        await api(`/api/secrets/${encodeURIComponent(name)}`, { method: 'DELETE' });
        clearRevealedSecrets(name);
        showToast(`Secret "${name}" deleted`, 'info');
        await loadLedgerSecrets();
        loadAboutInfo().catch(() => {});
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-seq]');
    if (jumpBtn) {
      await jumpToMessageInChannel(Number(jumpBtn.dataset.jumpSeq), jumpBtn.dataset.jumpCh || null);
      return;
    }
    const archMem = e.target.closest('[data-ledger-archive-mem]');
    if (archMem) {
      try {
        const nextArchived = archMem.dataset.archived !== '1';
        await api(`/api/memory/${archMem.dataset.ledgerArchiveMem}/archive`, {
          method: 'POST',
          body: JSON.stringify({ archived: nextArchived }),
        });
        showToast(nextArchived ? 'Memory archived' : 'Memory restored', 'info', 2000);
        await loadLedgerMemory();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const delMem = e.target.closest('[data-ledger-del-mem]');
    if (delMem) {
      if (!armDestructiveButton(delMem)) return;
      try {
        await api(`/api/memory/${delMem.dataset.ledgerDelMem}`, { method: 'DELETE' });
        showToast('Memory note deleted', 'info', 2000);
        await loadLedgerMemory();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      await copyToClipboard(copyBtn.dataset.copyText, `Copied ${copyBtn.dataset.copyText}`);
      return;
    }
    const editBtn = e.target.closest('[data-edit-finding]');
    if (editBtn) {
      openEditFindingForm(Number(editBtn.dataset.editFinding));
      return;
    }
    const delBtn = e.target.closest('[data-delete-finding]');
    if (delBtn) {
      if (!armDestructiveButton(delBtn)) return;
      try {
        await api(`/api/findings/${delBtn.dataset.deleteFinding}`, { method: 'DELETE' });
        showToast('Entry deleted', 'info');
        await loadFindings();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  // Agent Registration Form
  $('toggleAgentFormBtn').addEventListener('click', () => {
    $('agentForm').classList.toggle('hidden');
    if (!$('agentForm').classList.contains('hidden')) $('agentIdInput').focus();
  });
  $('cancelAgentFormBtn').addEventListener('click', () => $('agentForm').classList.add('hidden'));
  $('agentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/agents', {
        method: 'POST',
        body: JSON.stringify({
          agent: $('agentIdInput').value.trim(),
          display_name: $('agentNameInput').value.trim() || undefined,
          model: $('agentModelInput').value.trim() || undefined,
          status: $('agentStatusInput').value,
          focus: $('agentFocusInput').value.trim(),
        }),
      });
      $('agentForm').reset();
      $('agentForm').classList.add('hidden');
      showToast('Agent updated', 'success');
      await loadOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Optional Bus Sync
  $('syncBtn').addEventListener('click', async () => {
    try {
      const res = await api('/api/bridge/sync', { method: 'POST', body: '{}' });
      showToast(`Bus sync complete (${res.imported} imported)`, 'success');
      await Promise.all([loadOverview(), loadMessages()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Connect Apps Dialog
  $('connectAppsBtn').addEventListener('click', openConnectDialog);
  $('closeConnectBtn').addEventListener('click', () => $('connectDialog').close());
  $('connectDialog').addEventListener('close', () => {
    clearMintedToken();
    clearTimeout(connectPreviewTimer);
  });
  $('connectSearchInput')?.addEventListener('input', (e) => {
    state.connectQuery = e.target.value || '';
    renderConnectBrowser();
  });
  $('connectSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = filterConnectApps(state.connectCategory, state.connectQuery)[0];
      if (first) selectConnectClient(first.id);
    }
  });
  $('connectSearchClear')?.addEventListener('click', () => {
    state.connectQuery = '';
    if ($('connectSearchInput')) {
      $('connectSearchInput').value = '';
      $('connectSearchInput').focus();
    }
    renderConnectBrowser();
  });
  $('connectCategoryPills')?.addEventListener('click', (e) => {
    const catBtn = e.target.closest('[data-connect-cat]');
    if (!catBtn) return;
    state.connectCategory = catBtn.dataset.connectCat || 'popular';
    state.connectQuery = '';
    if ($('connectSearchInput')) $('connectSearchInput').value = '';
    renderConnectBrowser();
  });
  $('connectAppGrid')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-connect-reset]')) {
      state.connectCategory = 'all';
      state.connectQuery = '';
      if ($('connectSearchInput')) $('connectSearchInput').value = '';
      renderConnectBrowser();
      return;
    }
    const moreCat = e.target.closest('[data-connect-cat]');
    if (moreCat) {
      state.connectCategory = moreCat.dataset.connectCat || 'all';
      renderConnectBrowser();
      return;
    }
    const btn = e.target.closest('[data-client]');
    if (!btn) return;
    selectConnectClient(btn.dataset.client);
  });
  $('connectDetailCard')?.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'connectAgentName') {
      updateConnectAgentInPlace(e.target.value);
    }
  });
  $('connectDetailCard')?.addEventListener(
    'toggle',
    (e) => {
      if (e.target && e.target.id === 'connectManualDetails') {
        state.connectManualOpen = Boolean(e.target.open);
      }
    },
    true,
  );
  $('connectDetailCard')?.addEventListener('change', (e) => {
    const rewake = e.target?.closest('[data-hooks-rewake]');
    if (rewake) {
      state.hooksIncludeAsyncRewake = Boolean(rewake.checked);
      const cc = state.setupHooksData?.clients?.['claude-code'] || state.setupHooksData?.clients?.claude;
      if (cc?.installed && state.connectClient === 'claude') {
        applySetupHooks('claude-code', 'install');
      }
    }
  });
  $('connectDetailCard')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-chatgpt-origins]')) {
      toggleChatGPTOrigins();
      return;
    }
    const hookBtn = e.target.closest('[data-setup-hooks-action]');
    if (hookBtn) {
      applySetupHooks(hookBtn.dataset.hooksClient || '', hookBtn.dataset.setupHooksAction || 'install');
      return;
    }
    const applyBtn = e.target.closest('[data-setup-apply]');
    if (applyBtn) {
      applyConnectSetup(applyBtn.dataset.setupApply || 'connect');
      return;
    }
    const testBtn = e.target.closest('[data-setup-test-chat]');
    if (testBtn) {
      testConnectedAgentInChat(testBtn.dataset.setupTestChat);
      return;
    }
    if (e.target.closest('[data-copy-snippet]') || e.target.closest('#copyConnectBtn')) {
      copyToClipboard($('connectSnippetCode')?.textContent || '', 'Config snippet copied');
      return;
    }
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      copyToClipboard(copyBtn.dataset.copyText, copyBtn.dataset.copyLabel || 'Setup command copied');
      return;
    }
    if (e.target.closest('[data-open-byo-models]')) {
      $('connectDialog').close();
      openAgentsModal(null, 'openai-compat');
    }
  });
  $('detectedClientsBar').addEventListener('click', (e) => {
    if (e.target.closest('[data-connect-all-detected]')) {
      applyConnectAllDetected();
      return;
    }
    const pill = e.target.closest('[data-detected-tab]');
    if (!pill) return;
    selectConnectClient(pill.dataset.detectedTab, { ensureVisible: true });
  });
  $('tokenMintForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('tokenErr');
    if (errEl) errEl.textContent = '';
    const agent = cleanConnectAgent();
    const label = $('tokenLabelInput')?.value?.trim() || '';
    try {
      const res = await api('/api/tokens', {
        method: 'POST',
        body: JSON.stringify({ agent_id: agent, label }),
      });
      state.mintedToken = { id: res.record.id, agent_id: res.record.agent_id, token: res.token };
      if ($('mintedTokenBanner')) $('mintedTokenBanner').textContent = `Token for @${res.record.agent_id} — shown once, copy now`;
      if ($('mintedTokenValue')) $('mintedTokenValue').textContent = res.token;
      if ($('mintedTokenBox')) $('mintedTokenBox').classList.remove('hidden');
      if ($('tokenLabelInput')) $('tokenLabelInput').value = '';
      renderConnectSnippet();
      await loadScopedTokens();
      showToast(`Scoped token generated for @${res.record.agent_id}`, 'success');
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
    }
  });
  $('copyMintedTokenBtn')?.addEventListener('click', () => {
    if (state.mintedToken?.token) copyToClipboard(state.mintedToken.token, 'Scoped token copied');
  });
  $('dismissMintedTokenBtn')?.addEventListener('click', () => {
    clearMintedToken();
    renderConnectSnippet();
  });
  $('scopedTokenList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-revoke-token]');
    if (!btn) return;
    const id = Number(btn.dataset.revokeToken);
    if (!id) return;
    try {
      await api(`/api/tokens/${id}`, { method: 'DELETE' });
      if (state.mintedToken?.id === id) {
        clearMintedToken();
        renderConnectSnippet();
      }
      await loadScopedTokens();
      showToast('Scoped token revoked', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Command Palette
  $('cmdPaletteBtn').addEventListener('click', openPalette);
  $('paletteInput').addEventListener('input', () => {
    state.paletteIdx = 0;
    renderPalette();
  });
  $('paletteInput').addEventListener('keydown', (e) => {
    const items = state.paletteItems || [];
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.paletteIdx = (state.paletteIdx + 1) % items.length;
      renderPalette({ scrollSelected: true });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.paletteIdx = (state.paletteIdx - 1 + items.length) % items.length;
      renderPalette({ scrollSelected: true });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const picked = items[state.paletteIdx];
      $('paletteDialog').close();
      if (picked) picked.run();
    }
  });
  $('paletteList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-palette-idx]');
    if (!btn) return;
    const picked = (state.paletteItems || [])[Number(btn.dataset.paletteIdx)];
    $('paletteDialog').close();
    if (picked) picked.run();
  });

  // Auth Login Form
  async function signIn(tok) {
    $('authErr').textContent = '';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tok }),
      });
      if (res.status === 401) throw new Error('That token does not unlock this Hub. Choose the file for this copy of Agent Hub, or reopen its desktop shortcut.');
      if (!res.ok) throw new Error('Agent Hub could not sign you in. Please try again.');
      $('tokenInput').value = '';
      $('authDialog').close();
      await bootstrap();
    } catch (err) {
      $('authErr').textContent = err instanceof TypeError ? 'Could not reach Agent Hub. Reopen the app and try again.' : err.message;
    }
  }
  $('authChooseFile').addEventListener('click', () => $('authFile').click());
  $('authFile').addEventListener('change', async () => {
    const file = $('authFile').files[0];
    $('authFile').value = '';
    if (!file) return;
    if (file.name.toLowerCase() !== 'secret.token' || file.size > 4096) {
      $('authErr').textContent = 'Choose the file named secret.token in this Hub’s data folder.';
      return;
    }
    try {
      await signIn((await file.text()).trim());
    } catch {
      $('authErr').textContent = 'Could not read that file. Choose it again or paste your token.';
    }
  });
  $('authForm').addEventListener('submit', (e) => {
    e.preventDefault();
    signIn($('tokenInput').value.trim());
  });

  // v3.0 Harness UI controls (Diff Drawer, Terminal Drawer, Split View, Prompt Queue, Automations, Turn Action Dialog)
  initRightPanelSplitter();
  bindDiffContainerEvents($('diffBody'));
  bindDiffContainerEvents($('splitPaneBody'));
  bindTerminalContainerEvents($('terminalDrawer'));
  bindTerminalContainerEvents($('splitPaneBody'));
  bindPromptQueueEvents();
  bindAutomationsEvents();
  bindNeedsYouAndRelayEvents();
  bindBrowserDrawerEvents();
  bindOnboardingWizardEvents();
  bindVoiceDictationEvents();
  bindFindInThreadEvents();
  $('popoutChannelBtn')?.addEventListener('click', openPopoutChannelWindow);
  window.addEventListener('beforeunload', stopReadAloud);
  $('workspaceGitBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-diff-drawer]')) openDiffDrawer();
  });
  $('diffToggleBtn')?.addEventListener('click', () => {
    if (state.diffOpen) closeDiffDrawer();
    else openDiffDrawer();
  });
  $('closeDiffBtn')?.addEventListener('click', closeDiffDrawer);
  $('terminalToggleBtn')?.addEventListener('click', toggleTerminalDrawer);
  $('splitViewBtn')?.addEventListener('click', toggleSplitView);
  $('closeSplitBtn')?.addEventListener('click', () => setSplitMode('off'));
  $('splitPane')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-split-tab]');
    if (tab) setSplitMode(tab.dataset.splitTab);
  });
  $('splitPaneBody')?.addEventListener('click', async (e) => {
    if (state.splitMode !== 'room') return;
    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.code-block-wrap')?.querySelector('pre code')?.textContent || '';
      await copyToClipboard(code, 'Code block copied');
      return;
    }
    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      const msg = state.splitMessages.find((m) => Number(m.seq) === Number(copyMsgBtn.dataset.copyMsg));
      if (msg) await copyToClipboard(msg.body || '', `Copied #${msg.seq}`);
      else await copyMessageBySeq(Number(copyMsgBtn.dataset.copyMsg));
      return;
    }
    const readAloudBtn = e.target.closest('[data-read-aloud-seq]');
    if (readAloudBtn) {
      toggleReadAloud(Number(readAloudBtn.dataset.readAloudSeq));
      return;
    }
    const copyPromptLinkBtn = e.target.closest('[data-copy-prompt-link-seq]');
    if (copyPromptLinkBtn) {
      await copyPromptLinkBySeq(Number(copyPromptLinkBtn.dataset.copyPromptLinkSeq));
      return;
    }
    const openFileBtn = e.target.closest('[data-open-file]');
    if (openFileBtn) {
      if (e.shiftKey) await copyToClipboard(openFileBtn.dataset.openFile, `Copied ${openFileBtn.dataset.openFile}`);
      else await openFileInEditor(openFileBtn.dataset.openFile);
      return;
    }
    const dlAttBtn = e.target.closest('[data-download-attachment]');
    if (dlAttBtn) {
      await downloadAttachment(dlAttBtn.dataset.downloadAttachment, dlAttBtn.dataset.downloadName || 'attachment');
      return;
    }
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      await copyToClipboard(copyBtn.dataset.copyText, `Copied ${copyBtn.dataset.copyText}`);
      return;
    }
    const threadBtn = e.target.closest('[data-open-thread]');
    if (threadBtn) {
      await openThread(Number(threadBtn.dataset.openThread));
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-seq]');
    if (jumpBtn) {
      await jumpToMessageInChannel(Number(jumpBtn.dataset.jumpSeq), jumpBtn.dataset.jumpCh || state.splitChannel || null);
      return;
    }
  });
  $('splitChannelSelect')?.addEventListener('change', (e) => {
    state.splitChannel = e.target.value;
    loadSplitRoomMessages();
  });
  $('closeTurnActionBtn')?.addEventListener('click', () => $('turnActionDialog')?.close());
  $('turnActionDialog')?.addEventListener('click', (e) => {
    if (e.target === $('turnActionDialog')) $('turnActionDialog').close();
  });
  $('reconnectNowBtn')?.addEventListener('click', () => bootstrap());
  window.addEventListener('resize', () => applyRightPanelWidth());

  async function cycleActiveRunnerSetting(field) {
    if (state.uiMode === 'simple') return;
    const snap = runnerSnapshot();
    const chef = resolveActiveChef($('msgInput')?.value || '', { selectedChefId: state.selectedChefId, managedAgents: snap.agents });
    if (!chef) return showToast('No active runner to update.', 'info', 1800);
    const prov = (snap.info?.providers || []).find((p) => p.id === chef.config.provider);
    let choices = [];
    if (field === 'model') {
      const preset =
        chef.config.provider === 'acp' && chef.config.preset
          ? (snap.info?.acpPresets || snap.info?.presets || []).find((x) => x.id === chef.config.preset) || null
          : null;
      const seen = new Set();
      const add = (id) => {
        const clean = String(id || '').trim();
        if (clean && !seen.has(clean)) seen.add(clean);
      };
      for (const m of chef.state?.available_models || []) add(typeof m === 'string' ? m : m?.id);
      for (const m of preset?.liveModels || []) add(typeof m === 'string' ? m : m?.id);
      for (const m of prov?.liveModels || []) add(typeof m === 'string' ? m : m?.id);
      for (const m of chef.config.fallbackModels || []) add(m);
      for (const m of preset?.models || []) add(m);
      for (const m of prov?.models || []) add(m);
      choices = seen.size ? ['', ...seen] : [];
    } else if (field === 'effort') {
      choices = prov?.efforts || ['', 'low', 'medium', 'high', 'xhigh'];
    } else if (field === 'approvalMode') {
      choices = (prov?.approvalModes || ['ask', 'auto_safe', 'auto-edits', 'plan', 'read-only']).filter((m) => m !== 'yolo');
    }
    if (choices.length < 2) return;
    const cur = String(chef.config[field] || '');
    const idx = choices.indexOf(cur);
    const next = choices[(idx + 1) % choices.length];
    try {
      await patchManagedAgent(chef.config.id, { [field]: next });
      showToast(`@${chef.config.id} · ${field} → ${next || 'default'}`, 'success', 2000);
      lastKitchenBarHtml = null;
      renderKitchenBarUI();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // Global keyboard cockpit via keys.js registry
  const noOpenDialog = () => !document.querySelector('dialog[open]');
  const keyRegistry = createKeyRegistry(
    [
      {
        id: 'settings',
        combo: 'mod+,',
        label: 'Toggle Settings',
        category: 'Tools',
        allowInInput: true,
        run: () => {
          if ($('settingsDialog').open) $('settingsDialog').close();
          else openSettingsDialog('general');
        },
      },
      {
        id: 'palette',
        combo: 'mod+k',
        label: 'Command Palette',
        category: 'Navigation',
        allowInInput: true,
        run: () => {
          if ($('paletteDialog').open) $('paletteDialog').close();
          else openPalette();
        },
      },
      {
        id: 'find-in-thread',
        combo: 'mod+shift+f',
        label: 'Find in Current Room',
        category: 'Navigation',
        allowInInput: true,
        when: noOpenDialog,
        run: () => openFindInThread(),
      },
      {
        id: 'diff-drawer',
        combo: 'mod+shift+d',
        label: 'Toggle Git Diff & Review Drawer',
        category: 'Tools',
        allowInInput: true,
        when: () => noOpenDialog() && !isTeammateSession(),
        run: () => state.uiMode === 'simple' ? showGitChanges() : (state.diffOpen ? closeDiffDrawer() : openDiffDrawer()),
      },
      {
        id: 'terminal-drawer',
        combo: ['mod+j', 'ctrl+`'],
        label: 'Toggle Worktree Terminal Drawer',
        category: 'Tools',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => toggleTerminalDrawer(),
      },
      {
        id: 'split-view',
        combo: 'mod+\\',
        label: 'Toggle 2-Pane Split View',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => toggleSplitView(),
      },
      {
        id: 'next-blocked',
        combo: 'mod+shift+u',
        label: 'Jump to Next Blocked / Waiting Agent',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => jumpToNextBlocked(),
      },
      {
        id: 'cycle-model',
        combo: 'mod+shift+m',
        label: 'Cycle Active Runner Model',
        category: 'Composer',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => cycleActiveRunnerSetting('model'),
      },
      {
        id: 'cycle-effort',
        combo: 'mod+shift+e',
        label: 'Cycle Reasoning Effort',
        category: 'Composer',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => cycleActiveRunnerSetting('effort'),
      },
      {
        id: 'cycle-mode',
        combo: 'mod+shift+a',
        label: 'Cycle Permission Mode',
        category: 'Composer',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => cycleActiveRunnerSetting('approvalMode'),
      },
      {
        id: 'inspector',
        combo: 'mod+shift+l',
        label: 'Toggle MCP Protocol Trace Inspector',
        category: 'Tools',
        allowInInput: true,
        when: () => state.uiMode !== 'simple',
        run: () => toggleInspectorDialog(),
      },
      {
        id: 'sound',
        combo: 'mod+alt+m',
        label: 'Toggle Audio Cues',
        category: 'Tools',
        allowInInput: true,
        when: () => state.uiMode !== 'simple',
        run: () => toggleSoundCues(),
      },
      {
        id: 'view-chat',
        combo: ['mod+1', 'alt+1'],
        label: 'Switch to Rooms',
        category: 'Navigation',
        allowInInput: true,
        when: noOpenDialog,
        run: () => switchView('chat'),
      },
      {
        id: 'view-board',
        combo: ['mod+2', 'alt+2', 'alt+0'],
        label: 'Switch to Command Board',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => switchView('board'),
      },
      {
        id: 'view-claims',
        combo: ['mod+3', 'alt+3'],
        label: 'Switch to Scopes',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => switchView('claims'),
      },
      {
        id: 'view-findings',
        combo: ['mod+4', 'alt+4'],
        label: 'Switch to Ledger',
        category: 'Navigation',
        allowInInput: true,
        when: noOpenDialog,
        run: () => switchView('findings'),
      },
      {
        id: 'view-radar',
        combo: ['mod+5', 'alt+5'],
        label: 'Switch to Swarm Radar',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => switchView('radar'),
      },
      {
        id: 'view-automations',
        combo: ['mod+6', 'alt+6'],
        label: 'Switch to Routines & Skills',
        category: 'Navigation',
        allowInInput: true,
        when: () => noOpenDialog() && state.uiMode !== 'simple',
        run: () => switchView('automations'),
      },
      {
        id: 'shortcuts',
        combo: '?',
        label: 'Open Keyboard Shortcuts',
        category: 'Help',
        when: noOpenDialog,
        run: () => openShortcutsDialog(),
      },
      {
        id: 'search',
        combo: '/',
        label: 'Focus Search',
        category: 'Navigation',
        when: noOpenDialog,
        run: () => {
          $('searchBox').focus();
          $('searchBox').select();
        },
      },
      {
        id: 'compose',
        combo: 'c',
        label: 'Focus Room Composer',
        category: 'Messaging',
        when: noOpenDialog,
        run: () => {
          if (state.view !== 'chat') switchView('chat');
          $('msgInput')?.focus();
        },
      },
      {
        id: 'voice-dictation',
        combo: 'alt+v',
        label: 'Toggle Push-to-Talk Voice Dictation',
        category: 'Composer',
        allowInInput: true,
        when: () => noOpenDialog() && state.view === 'chat',
        run: () => toggleVoiceDictation(),
      },
      {
        id: 'escape',
        combo: 'escape',
        label: 'Cancel Edit / Close Drawers',
        category: 'Navigation',
        allowInInput: true,
        when: () =>
          noOpenDialog() &&
          (state.speakingSeq != null ||
            state.findInThread.open ||
            state.voice.active ||
            state.editingSeq != null ||
            state.attentionExpanded ||
            state.threadSeq != null ||
            state.inspectedAgentId != null ||
            state.diffOpen ||
            state.terminalOpen ||
            state.browser.open ||
            $('leftSidebar').classList.contains('open') ||
            $('rightPanel').classList.contains('open') ||
            !$('mentionPopup').classList.contains('hidden') ||
            ($('mobileOverflowMenu') && !$('mobileOverflowMenu').classList.contains('hidden'))),
        run: () => {
          if (state.speakingSeq != null) {
            stopReadAloud();
            return;
          }
          if (state.findInThread.open) {
            closeFindInThread({ focusComposer: true });
            return;
          }
          if (state.voice.active) {
            stopVoiceDictation();
            return;
          }
          if (state.editingSeq != null) {
            state.editingSeq = null;
            renderMessages({ stickToBottom: false });
          }
          if (state.attentionExpanded) {
            state.attentionExpanded = false;
            renderAttention();
          }
          if (!$('mentionPopup').classList.contains('hidden')) {
            hideMentionPopup();
            return;
          }
          if (state.browser.open) closeBrowserDrawer();
          else if (state.threadSeq != null) closeThread();
          else if (state.inspectedAgentId != null) closeKitchenInspector();
          else if (state.diffOpen) closeDiffDrawer();
          else if (state.terminalOpen) closeTerminalDrawer();
          $('mobileOverflowMenu')?.classList.add('hidden');
          $('mobileMoreBtn')?.setAttribute('aria-expanded', 'false');
          closeMobileDrawers();
          hideMentionPopup();
        },
      },
    ],
    { target: window },
  );
  keyRegistry.attach(window);

  // Periodic presence & live file-lease TTL refresh (every 30s)
  setInterval(() => {
    if (document.hidden) return;
    if (state.agents.length || state.view === 'radar') {
      scheduleSseBurstPaint({
        roster: state.agents.length > 0,
        radar: state.view === 'radar',
      });
    }
    if (
      state.view === 'claims' &&
      state.claimsViewMode !== 'worktrees' &&
      state.claims.length > 0 &&
      !state.draggingScopeKey &&
      !$('claimsList')?.querySelector('.is-armed')
    ) {
      renderClaims();
    }
    if ($('needsYouDrawer')?.open) {
      renderNeedsYouDrawerUI();
    }
  }, 30000);
}

// ---------------- Bootstrap ----------------

async function bootstrap(attempt = 1) {
  const banner = $('reconnectBanner');
  const bannerText = $('reconnectBannerText');
  try {
    await loadPublicConfig();
    await loadOverview();
    if (state.requestedInitialChannel) {
      const req = state.requestedInitialChannel;
      state.requestedInitialChannel = '';
      if (req === 'all') {
        state.channel = 'all';
      } else {
        const reqLow = req.toLowerCase();
        const wsChs = workspaceChannels();
        const matched =
          wsChs.find((c) => String(c.name || '').toLowerCase() === reqLow) ||
          wsChs.find((c) => String(c.display_name || '').toLowerCase() === reqLow) ||
          (state.channels || []).find((c) => String(c.name || '').toLowerCase() === reqLow);
        if (matched && matched.name) {
          const targetWs = matched.workspace_id || 'default';
          if (targetWs !== state.workspaceId && state.workspaces.some((w) => w.id === targetWs && !w.archived)) {
            state.workspaceId = saveActiveWorkspace(window.localStorage, targetWs);
            renderWorkspaceBar();
            populateChannelAndProjectSelects();
          }
          state.channel = matched.name;
        }
      }
      renderChannels();
      updateHeader();
    }
    await loadMessages();
    banner?.classList.add('hidden');
    restoreChannelDraft(composerChannel());
    hydratePromptLinkFromUrl();
    loadAboutInfo();
    loadAttention();
    loadNeedsYou().catch(() => {});
    loadUsageData();
    loadMcpTraces();
    loadWorkspaceRepos().then(() => loadGitStatus()).catch(() => {});
    loadWorkspaceSkills().catch(() => {});
    loadReachability().catch(() => {});
    loadChannelMembers().catch(() => {});
    checkOnboardingAutoOpen().catch(() => {});
    connectSSE();
  } catch (err) {
    if (err?.status === 401) {
      banner?.classList.add('hidden');
      // Unauthorized dialog already shown by api(); still populate version badge from /health
      fetch('/health', { credentials: 'same-origin' })
        .then((res) => (res.ok ? res.json() : null))
        .then((h) => {
          if (h?.version) applyVersionBadge(h.version);
        })
        .catch(() => {});
      return;
    }
    if (attempt < 3) {
      const delayMs = 400 * Math.pow(2, attempt - 1);
      if (banner && bannerText) {
        bannerText.textContent = `Connecting to local Agent Hub (attempt ${attempt + 1}/3)…`;
        banner.classList.remove('hidden');
      }
      setTimeout(() => bootstrap(attempt + 1), delayMs);
    } else if (banner && bannerText) {
      bannerText.textContent = 'Could not reach local Agent Hub server. Make sure the server is running and retry.';
      banner.classList.remove('hidden');
      setConnectionState('offline', 'Server unreachable');
    }
  }
}

function initPwaSupport() {
  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  const isDesktop = isDesktopShell(window);
  if (isHttp && !isDesktop && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* optional on non-secure origins or browsers that disallow SW */
    });
  }
  let deferredPrompt = null;
  const btn = $('installPwaBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (btn) btn.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (btn) btn.classList.add('hidden');
    showToast('Agent Hub installed as a standalone app', 'success');
  });
  if (btn) {
    btn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } catch {
        /* ignore */
      }
      deferredPrompt = null;
      btn.classList.add('hidden');
    });
  }
}

function initToastEnhancer() {
  const region = $('toastRegion');
  if (!region || typeof MutationObserver === 'undefined') return;

  const enhance = (el) => {
    if (!el || el.nodeType !== 1 || !el.classList.contains('toast') || el.dataset.toastEnhanced === '1') return;
    const rawMsg = (el.textContent || '').trim();
    const variant = el.classList.contains('toast-error')
      ? 'error'
      : el.classList.contains('toast-success')
        ? 'success'
        : 'info';
    // Deduplicate identical active toasts so rapid clicks never spam the stack
    const key = `${variant}:${rawMsg}`;
    for (const prev of [...region.querySelectorAll('.toast[data-toast-key]')]) {
      if (prev !== el && prev.dataset.toastKey === key) prev.remove();
    }
    el.dataset.toastEnhanced = '1';
    el.dataset.toastKey = key;
    const iconName = variant === 'error' ? 'xCircle' : variant === 'success' ? 'checkCircle' : 'bell';
    el.innerHTML = `<span class="toast-icon" aria-hidden="true">${iconSvg(iconName)}</span><span class="toast-body">${escHtml(rawMsg)}</span><button type="button" class="toast-close" aria-label="Dismiss notification">${iconSvg('close')}</button>`;
  };

  region.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('.toast-close');
    if (closeBtn) closeBtn.closest('.toast')?.remove();
  });

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) enhance(node);
    }
  });
  observer.observe(region, { childList: true });
}

hydrateIcons();
initToastEnhancer();
initPopoutMode();
initTheme();
initWorkspaceMode();
syncSoundToggleBtn();
syncClaimsViewToggle();
initPwaSupport();
bindEvents();
try {
  if (localStorage.getItem('ahub_composer_options') === '1') setComposerOptionsOpen(true);
} catch {
  /* ignore */
}
initRunners({
  state,
  renderRoster,
  jumpToMessage,
  updateDocumentTitle,
  openDiffDrawer,
  refreshUsageTelemetry() {
    loadUsageData().catch(() => {});
  },
  onBudgetExceeded(payload) {
    const aid = payload?.agent_id || payload?.agent || 'agent';
    const cap = Number(payload?.max_budget_usd ?? payload?.maxBudgetUsd ?? 0);
    playCue('alert');
    showToast(`@${aid} paused — reached budget cap${cap > 0 ? ` ($${cap.toFixed(2)})` : ''}`, 'error', 5500);
    loadUsageData().catch(() => {});
    loadAttention().catch(() => {});
    sendDesktopNotification('budget', payload || {}, () => {
      if (payload?.seq) jumpToMessageInChannel(Number(payload.seq), payload.channel || null);
      else openUsageDialog();
    });
  },
  openChannel(ch) {
    if (state.view !== 'chat' || (state.channel !== 'all' && state.channel !== ch)) {
      state.channel = ch;
      switchView('chat');
      loadMessages();
    }
  },
  afterAgentsChanged() {
    loadOverview().catch(() => {});
  },
  onRunnerStateChanged() {
    const snap = runnerSnapshot();
    const activeRuns = Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [];
    for (const run of activeRuns) {
      if (run?.agent) clearWakeStatusForAgent(run.agent, run.channel || '', Infinity, { deferPaint: true });
    }
    scheduleSseBurstPaint({
      kitchenBar: true,
      promptQueue: true,
      channels: true,
      board: true,
      radar: true,
      kitchenInspector: true,
      docTitle: true,
      wakeBarsAll: true,
    });
  },
});
bootstrap();
