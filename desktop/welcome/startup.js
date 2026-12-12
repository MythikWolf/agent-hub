(() => {
  const card = document.querySelector('.startup-card');
  const statusEl = document.getElementById('status');
  const detailEl = document.getElementById('detail');
  const actionsEl = document.getElementById('actions');
  const installNodeBtn = document.getElementById('installNodeBtn');
  const retryBtn = document.getElementById('retry');
  const useBuiltinBtn = document.getElementById('useBuiltinBtn');
  const settingsToggleBtn = document.getElementById('settingsToggle');
  const roomForm = document.getElementById('roomForm');
  const roomPortInput = document.getElementById('roomPort');
  const roomDirInput = document.getElementById('roomDir');
  const closeToTrayInput = document.getElementById('closeToTray');
  const formErrorEl = document.getElementById('formError');
  const saveConnectBtn = document.getElementById('saveConnectBtn');
  const formBuiltinBtn = document.getElementById('formBuiltinBtn');
  const cancelSettingsBtn = document.getElementById('cancelSettingsBtn');
  const configPathEl = document.getElementById('configPath');
  const versionLabelEl = document.getElementById('versionLabel');

  const params = new URLSearchParams(window.location.search);
  const isSwitchMode = params.get('switch') === '1';

  function getTauri() {
    return window.__TAURI__ || null;
  }

  function applyStatus(detail) {
    if (!detail || typeof detail !== 'object') return;
    const phase = String(detail.phase || 'checking');
    const message = String(detail.message || 'Opening your room…');
    const attempt = Number(detail.attempt || 1);
    const action = detail.action ? String(detail.action) : '';
    const extraDetail = detail.detail ? String(detail.detail) : '';

    if (card) card.dataset.phase = phase;
    if (statusEl) statusEl.textContent = message;

    if (detailEl) {
      if (phase === 'error') {
        const text = extraDetail || (attempt > 1 ? `Stopped after ${attempt} attempts` : '');
        detailEl.textContent = text;
        detailEl.hidden = !text;
      } else if (phase !== 'connected' && phase !== 'idle' && attempt > 1) {
        detailEl.textContent = `Attempt ${attempt} · Retrying automatically…`;
        detailEl.hidden = false;
      } else {
        detailEl.textContent = '';
        detailEl.hidden = true;
      }
    }

    const isError = phase === 'error';
    const needsNode = isError && action === 'install_node';
    const wantsSettings = isError && action === 'open_settings';

    if (actionsEl) {
      actionsEl.hidden = !isError;
    }
    if (wantsSettings && roomForm) {
      roomForm.hidden = false;
      loadRoomConfig().catch(() => {});
    }
    if (installNodeBtn) {
      installNodeBtn.hidden = !needsNode;
      installNodeBtn.disabled = false;
    }
    if (retryBtn) {
      retryBtn.hidden = !isError;
      retryBtn.disabled = false;
      retryBtn.className = needsNode ? 'startup-secondary' : 'startup-retry';
    }
    if (useBuiltinBtn) {
      useBuiltinBtn.hidden = !isError || needsNode;
      useBuiltinBtn.disabled = false;
    }
  }

  window.__ahubConnectStatus = function onNativeConnectStatus(detail) {
    applyStatus(detail);
    window.dispatchEvent(new CustomEvent('connect-status', { detail }));
  };

  async function loadRoomConfig() {
    const tauri = getTauri();
    if (!tauri?.core?.invoke) return null;
    try {
      const cfg = await tauri.core.invoke('get_room_config');
      if (roomPortInput) roomPortInput.value = String(cfg.port || cfg.default_port || 18792);
      if (roomDirInput) roomDirInput.value = cfg.directory || '';
      if (closeToTrayInput) closeToTrayInput.checked = cfg.close_to_tray !== false;
      if (configPathEl && cfg.config_file) {
        configPathEl.textContent = cfg.config_file;
        configPathEl.hidden = false;
      }
      if (versionLabelEl && cfg.version) {
        versionLabelEl.textContent = `v${cfg.version} · Local · Private`;
      }
      return cfg;
    } catch {
      return null;
    }
  }

  function triggerReconnect() {
    if (formErrorEl) formErrorEl.hidden = true;
    if (roomForm) roomForm.hidden = true;
    applyStatus({ phase: 'checking', message: 'Opening your room…', attempt: 1 });
    const tauri = getTauri();
    if (tauri?.core?.invoke) {
      tauri.core.invoke('reconnect_room').catch(() => {
        window.location.replace('index.html');
      });
    } else {
      window.location.replace('index.html');
    }
  }

  async function switchToBuiltinRoom() {
    if (formErrorEl) formErrorEl.hidden = true;
    if (roomForm) roomForm.hidden = true;
    applyStatus({ phase: 'starting', message: 'Starting your local room…', attempt: 1 });
    const tauri = getTauri();
    if (tauri?.core?.invoke) {
      try {
        await tauri.core.invoke('use_builtin_room');
      } catch (err) {
        applyStatus({
          phase: 'error',
          message: String(err || 'Could not switch to the built-in local room.'),
          attempt: 1,
        });
      }
    } else {
      window.location.replace('index.html');
    }
  }

  if (installNodeBtn) {
    installNodeBtn.addEventListener('click', async () => {
      const tauri = getTauri();
      if (tauri?.core?.invoke) {
        try {
          await tauri.core.invoke('open_node_download');
        } catch (err) {
          if (detailEl) {
            detailEl.textContent = String(err || 'Open https://nodejs.org/en/download in your browser.');
            detailEl.hidden = false;
          }
        }
      }
    });
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      retryBtn.disabled = true;
      triggerReconnect();
    });
  }

  if (useBuiltinBtn) {
    useBuiltinBtn.addEventListener('click', () => {
      useBuiltinBtn.disabled = true;
      switchToBuiltinRoom();
    });
  }

  if (formBuiltinBtn) {
    formBuiltinBtn.addEventListener('click', () => {
      formBuiltinBtn.disabled = true;
      switchToBuiltinRoom().finally(() => {
        formBuiltinBtn.disabled = false;
      });
    });
  }

  if (settingsToggleBtn) {
    settingsToggleBtn.addEventListener('click', async () => {
      await loadRoomConfig();
      if (roomForm) roomForm.hidden = !roomForm.hidden;
    });
  }

  if (cancelSettingsBtn) {
    cancelSettingsBtn.addEventListener('click', () => {
      if (isSwitchMode) {
        triggerReconnect();
      } else if (roomForm) {
        roomForm.hidden = true;
      }
    });
  }

  if (roomForm) {
    roomForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (formErrorEl) formErrorEl.hidden = true;
      const port = Number(roomPortInput?.value || 0);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        if (formErrorEl) {
          formErrorEl.textContent = 'Enter a valid port between 1 and 65535.';
          formErrorEl.hidden = false;
        }
        return;
      }
      const directory = (roomDirInput?.value || '').trim();
      const closeToTray = Boolean(closeToTrayInput?.checked);
      const tauri = getTauri();
      if (!tauri?.core?.invoke) {
        triggerReconnect();
        return;
      }
      if (saveConnectBtn) saveConnectBtn.disabled = true;
      try {
        await tauri.core.invoke('save_room_config', {
          port,
          directory: directory || null,
          closeToTray,
        });
        triggerReconnect();
      } catch (err) {
        if (formErrorEl) {
          formErrorEl.textContent = String(err || 'Could not save room settings.');
          formErrorEl.hidden = false;
        }
      } finally {
        if (saveConnectBtn) saveConnectBtn.disabled = false;
      }
    });
  }

  // Subscribe to native Tauri `connect-status` events when running inside Desktop.
  const tauri = getTauri();
  if (tauri?.event?.listen) {
    tauri.event.listen('connect-status', (ev) => {
      applyStatus(ev.payload);
    }).catch(() => {});
  }

  loadRoomConfig();

  if (isSwitchMode) {
    applyStatus({ phase: 'idle', message: 'Switch or configure your local room', attempt: 1 });
    loadRoomConfig().then(() => {
      if (roomForm) roomForm.hidden = false;
    });
  }
})();
