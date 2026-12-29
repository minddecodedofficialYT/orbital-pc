(function () {
  'use strict';

  const api = window.orbitalApi;
  let appData = null;
  let activeProxySection = 'MY_PROXY';
  let activeMyFilter = 'MY_ROTATING';
  let activeFreeFilter = 'ACTIVE';
  let selectedSingleProxyId = null;
  let routingMode = 'AUTO'; // AUTO | DIRECT
  let editingSteps = [];
  let toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function showToast(msg) {
    const el = $('toast-bar');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function switchTab(tabName) {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function populatePresetsDropdown() {
    if (!appData) return;
    const sel = $('auto-preset');
    const prev = sel.value || 'ADS_WALA';
    sel.innerHTML = '';

    for (const key of Object.keys(appData.workflowPresets)) {
      const p = appData.workflowPresets[key];
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.label} (${p.steps.length} steps)`;
      sel.appendChild(opt);
    }

    for (const cw of appData.state.customWorkflows || []) {
      const opt = document.createElement('option');
      opt.value = `CUSTOM:${cw.id}`;
      opt.textContent = `[My] ${cw.name} (${cw.steps.length} steps)`;
      sel.appendChild(opt);
    }

    sel.value = prev && Array.from(sel.options).some((o) => o.value === prev) ? prev : 'ADS_WALA';
    syncSelectedPresetSteps();
  }

  function syncSelectedPresetSteps() {
    if (!appData) return;
    const val = $('auto-preset').value || 'ADS_WALA';
    if (val.startsWith('CUSTOM:')) {
      const id = val.slice(7);
      const cw = (appData.state.customWorkflows || []).find((x) => x.id === id);
      editingSteps = cw ? cw.steps.map((s) => ({ ...s })) : [];
      $('auto-preset-summary').textContent = `Custom Workflow · ${editingSteps.length} steps`;
    } else {
      const preset = appData.workflowPresets[val] || appData.workflowPresets.ADS_WALA;
      editingSteps = preset.steps.map((s) => ({ ...s }));
      $('auto-preset-summary').textContent = preset.summary;
    }
    $('steps-count').textContent = String(editingSteps.length);
  }

  function buildCurrentAutomationSpec() {
    const allowedOtherFolders = [];
    document.querySelectorAll('.other-folder-tick').forEach((chk) => {
      if (chk.checked) allowedOtherFolders.push(chk.value);
    });
    const kws = String($('org-keywords').value || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

    return {
      urlsText: $('auto-urls').value,
      mode: $('auto-mode').value,
      workflowPresetId: $('auto-preset').value.startsWith('CUSTOM:') ? 'CUSTOM' : $('auto-preset').value,
      customSteps: editingSteps,
      customJs: $('auto-custom-js').value,
      tabCount: Number($('auto-tabs').value || 2),
      deviceMix: $('auto-device-mix').value,
      visibleBrowser: $('auto-visible-browser').checked,
      autoMode: $('auto-loop-mode').checked,
      autoCycles: Number($('auto-cycles').value || 3),
      organic: {
        ...(appData?.state?.organicConfig || {}),
        enabled: $('org-enabled').checked,
        sourceMode: $('org-source-mode').value,
        speedMultiplier: Number($('org-speed').value || 1.0),
        keywords: kws,
      },
      routing: {
        mode: routingMode,
        singleProxyId: selectedSingleProxyId,
        allowMyRotating: $('pool-rotating').checked,
        allowMyFixed: $('pool-fixed').checked,
        allowFree: $('pool-free').checked,
        allowedOtherFolders,
      },
    };
  }

  function renderAll() {
    if (!appData) return;
    const { state, runtime, browser } = appData;
    const stats = state.settings.stats || {};

    // Home stats & browser
    $('stat-sessions').textContent = String(stats.sessions || 0);
    $('stat-tabs').textContent = String(stats.tabsOpened || 0);
    $('stat-scrolls').textContent = String(stats.scrolls || 0);
    $('stat-clicks').textContent = String(stats.clicks || 0);

    $('sidebar-browser-status').textContent = browser.found
      ? `Browser Ready: ${browser.label}`
      : 'No Chrome/Chromium found';
    $('home-browser-detail').textContent = browser.found
      ? `Using ${browser.label} (${browser.path})`
      : 'No local Chrome or Edge found. Click "Download Chromium" to auto-install Playwright Chromium.';

    const liveSessions = (runtime.sessions || []).filter((s) => s.status === 'RUNNING');
    $('nav-sessions-badge').textContent = String(liveSessions.length);
    $('nav-proxies-badge').textContent = String((state.proxies || []).length);
    $('nav-schedules-badge').textContent = String((state.schedules || []).length);
    $('home-active-count').textContent = `${liveSessions.length} live`;

    $('home-active-list').innerHTML = liveSessions.length
      ? liveSessions.map((s) => `<div><strong>${escapeHtml(s.name)}</strong> · ${escapeHtml(s.statusMessage)}</div>`).join('')
      : 'No active sessions right now.';

    // Routing counts
    const proxies = state.proxies || [];
    const rotCnt = proxies.filter((p) => p.section === 'MY_ROTATING' && p.enabled).length;
    const fixCnt = proxies.filter((p) => p.section === 'MY_FIXED' && p.enabled).length;
    const freeCnt = proxies.filter((p) => p.section === 'FREE' && p.enabled && p.lastTestStatus !== 'BLACKLISTED').length;
    $('cnt-rot').textContent = String(rotCnt);
    $('cnt-fix').textContent = String(fixCnt);
    $('cnt-free').textContent = String(freeCnt);
    $('routing-status-line').textContent = `Fixed ready: ${fixCnt} · Rotating: ${rotCnt} · 24h per-website cooldown active`;

    const folderWrap = $('other-folders-ticks');
    const prevChecked = new Set(Array.from(document.querySelectorAll('.other-folder-tick:checked')).map((c) => c.value));
    folderWrap.innerHTML = (state.otherIpFolders || []).map((folder) => {
      const cnt = proxies.filter((p) => p.section === 'OTHER_IP' && (p.folderName || 'Other IP') === folder && p.enabled).length;
      return `<label class="tick-chip"><input type="checkbox" class="other-folder-tick" value="${escapeHtml(folder)}" ${prevChecked.has(folder) ? 'checked' : ''} /> ${escapeHtml(folder)} (${cnt})</label>`;
    }).join('');

    const single = selectedSingleProxyId ? proxies.find((p) => p.id === selectedSingleProxyId) : null;
    if (single) {
      $('single-proxy-banner').textContent = `Single Proxy Active: ${single.profileName} (${single.host}:${single.port}) — tap proxy again or Use Auto Pool to return to Auto`;
      $('single-proxy-banner').classList.remove('hidden');
      $('btn-clear-single-proxy').classList.remove('hidden');
    } else {
      $('single-proxy-banner').classList.add('hidden');
      $('btn-clear-single-proxy').classList.add('hidden');
    }

    // Organic UI sync
    const org = state.organicConfig || {};
    $('organic-summary-text').textContent = org.enabled
      ? `${org.sourceMode} · Speed ${org.speedMultiplier || 1}x`
      : 'Disabled (opens target directly)';

    renderProxyScreen();
    renderSessionsScreen();
    renderSchedulesScreen();
    renderReportsAndSettings();
  }

  function renderProxyScreen() {
    const proxies = appData.state.proxies || [];
    const folders = appData.state.otherIpFolders || ['Other IP'];
    const sectionTabsEl = $('proxy-section-tabs');
    const sections = [
      { id: 'MY_PROXY', label: `My Proxy (${proxies.filter((p) => p.section === 'MY_ROTATING' || p.section === 'MY_FIXED').length})` },
      { id: 'FREE', label: `Free Proxy (${proxies.filter((p) => p.section === 'FREE').length})` },
      ...folders.map((f) => ({ id: `OTHER:${f}`, label: `${f} (${proxies.filter((p) => p.section === 'OTHER_IP' && (p.folderName || 'Other IP') === f).length})` })),
    ];

    sectionTabsEl.innerHTML = sections.map((sec) =>
      `<button class="sec-tab ${activeProxySection === sec.id ? 'active' : ''}" data-sec="${escapeHtml(sec.id)}">${escapeHtml(sec.label)}</button>`
    ).join('');

    sectionTabsEl.querySelectorAll('.sec-tab').forEach((btn) => {
      btn.onclick = () => {
        activeProxySection = btn.dataset.sec;
        renderProxyScreen();
      };
    });

    $('my-subtabs').classList.toggle('hidden', activeProxySection !== 'MY_PROXY');
    $('free-subtabs').classList.toggle('hidden', activeProxySection !== 'FREE');

    let filtered = [];
    if (activeProxySection === 'MY_PROXY') {
      filtered = proxies.filter((p) => p.section === activeMyFilter);
    } else if (activeProxySection === 'FREE') {
      filtered = proxies.filter((p) => {
        if (p.section !== 'FREE') return false;
        if (activeFreeFilter === 'ACTIVE') return p.lastTestStatus === 'REACHABLE';
        if (activeFreeFilter === 'BLACKLISTED') return p.lastTestStatus === 'BLACKLISTED';
        return p.lastTestStatus !== 'REACHABLE' && p.lastTestStatus !== 'BLACKLISTED';
      });
    } else if (activeProxySection.startsWith('OTHER:')) {
      const folder = activeProxySection.slice(6);
      filtered = proxies.filter((p) => p.section === 'OTHER_IP' && (p.folderName || 'Other IP') === folder);
    }

    const listEl = $('proxy-list-container');
    if (!filtered.length) {
      listEl.innerHTML = `<div class="muted" style="padding:18px;text-align:center;">No proxies in this view yet. Add or Bulk Import above.</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((p) => {
      const isSel = selectedSingleProxyId === p.id;
      const badgeCls = p.lastTestStatus === 'REACHABLE' ? 'green' : (p.lastTestStatus === 'UNTESTED' ? 'amber' : 'red');
      const statusText = p.lastLatencyMs ? `${p.lastTestStatus} (${p.lastLatencyMs}ms)` : p.lastTestStatus;
      return `
        <div class="proxy-row ${isSel ? 'selected' : ''}" data-pid="${escapeHtml(p.id)}">
          <div>
            <strong>${escapeHtml(p.profileName)}</strong> ${isSel ? '<span class="badge">Selected</span>' : ''}
            <div class="muted">${escapeHtml(p.protocol)} · ${escapeHtml(p.host)}:${p.port}${p.country ? ` · ${escapeHtml(p.country)}` : ''}${p.lastExitIp ? ` · Exit ${escapeHtml(p.lastExitIp)}` : ''}</div>
          </div>
          <div class="row-gap">
            <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>
            <button class="btn-soft btn-test-proxy" data-pid="${escapeHtml(p.id)}">Test</button>
            <button class="btn-danger btn-del-proxy" data-pid="${escapeHtml(p.id)}">Delete</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.proxy-row').forEach((row) => {
      row.onclick = (e) => {
        if (e.target.closest('button')) return;
        const pid = row.dataset.pid;
        // Toggle single-proxy selection cleanly (tap again deselects back to Auto)
        selectedSingleProxyId = (selectedSingleProxyId === pid) ? null : pid;
        renderAll();
        showToast(selectedSingleProxyId ? 'Single proxy selected for automation' : 'Returned to Auto Pool routing');
      };
    });

    listEl.querySelectorAll('.btn-test-proxy').forEach((btn) => {
      btn.onclick = async () => {
        btn.textContent = 'Testing...';
        btn.disabled = true;
        const res = await api.testProxy(btn.dataset.pid);
        showToast(`${res.status}: ${res.message}`);
      };
    });

    listEl.querySelectorAll('.btn-del-proxy').forEach((btn) => {
      btn.onclick = async () => {
        if (selectedSingleProxyId === btn.dataset.pid) selectedSingleProxyId = null;
        await api.deleteProxy(btn.dataset.pid);
        showToast('Proxy deleted');
      };
    });
  }

  function renderSessionsScreen() {
    const sessions = appData.runtime.sessions || [];
    const el = $('sessions-container');
    if (!sessions.length) {
      el.innerHTML = '<div class="card muted">No sessions launched yet.</div>';
      return;
    }

    el.innerHTML = sessions.map((s) => `
      <div class="card">
        <div class="card-head-row">
          <div>
            <h3>${escapeHtml(s.name)} <span class="badge ${s.status === 'RUNNING' ? 'green' : ''}">${escapeHtml(s.status)}</span></h3>
            <div class="muted">${escapeHtml(s.targetUrl)} · Cycles: ${s.cycles} · Tabs: ${s.tabsOpened} · Scrolls: ${s.scrolls} · Clicks: ${s.clicks} · Errors: ${s.errors}</div>
            <div class="muted">${escapeHtml(s.statusMessage)}</div>
          </div>
          <div class="row-gap">
            ${s.status === 'RUNNING' ? `<button class="btn-soft btn-stop-ses" data-sid="${escapeHtml(s.id)}">Stop</button>` : ''}
            <button class="btn-danger btn-del-ses" data-sid="${escapeHtml(s.id)}">Delete</button>
          </div>
        </div>
        <div class="tab-cards-grid">
          ${(s.tabs || []).map((t) => `
            <div class="tab-mini-card">
              <div><strong>${escapeHtml(t.title)}</strong> · <span class="badge">${escapeHtml(t.status)}</span></div>
              <div class="muted">Device: ${escapeHtml(t.deviceName || '-')}</div>
              <div class="muted">Exit IP: ${escapeHtml(t.exitIp)} (${escapeHtml(t.country || '-')})</div>
              <div class="muted">${escapeHtml(t.stepLabel)}</div>
            </div>
          `).join('')}
        </div>
        ${(s.logs && s.logs.length) ? `<div class="log-box">${escapeHtml(s.logs.join('\n'))}</div>` : ''}
      </div>
    `).join('');

    el.querySelectorAll('.btn-stop-ses').forEach((b) => {
      b.onclick = () => api.stopSession(b.dataset.sid);
    });
    el.querySelectorAll('.btn-del-ses').forEach((b) => {
      b.onclick = () => api.deleteSession(b.dataset.sid);
    });
  }

  function renderSchedulesScreen() {
    const schedules = appData.state.schedules || [];
    const el = $('schedules-container');
    if (!schedules.length) {
      el.innerHTML = '<div class="card muted">No schedules yet. Set up New Automation and click "+ Save Current Automation as Schedule".</div>';
      return;
    }
    el.innerHTML = schedules.map((sch) => `
      <div class="card">
        <div class="card-head-row">
          <div>
            <h3>${escapeHtml(sch.name)} <span class="badge ${sch.enabled ? 'green' : 'amber'}">${sch.enabled ? 'Enabled' : 'Paused'}</span></h3>
            <div class="muted">Time: ${escapeHtml(sch.timeHhMm)} (${escapeHtml(sch.repeatMode)}) · URL: ${escapeHtml((sch.spec && sch.spec.urlsText) || '')} · Tabs: ${(sch.spec && sch.spec.tabCount) || 1}</div>
          </div>
          <div class="row-gap">
            <button class="btn-soft btn-toggle-sch" data-id="${escapeHtml(sch.id)}">${sch.enabled ? 'Pause' : 'Enable'}</button>
            <button class="btn-danger btn-del-sch" data-id="${escapeHtml(sch.id)}">Delete</button>
          </div>
        </div>
      </div>
    `).join('');

    el.querySelectorAll('.btn-toggle-sch').forEach((b) => {
      b.onclick = async () => {
        const sch = appData.state.schedules.find((x) => x.id === b.dataset.id);
        if (sch) await api.saveSchedule({ ...sch, enabled: !sch.enabled });
      };
    });
    el.querySelectorAll('.btn-del-sch').forEach((b) => {
      b.onclick = () => api.deleteSchedule(b.dataset.id);
    });
  }

  function renderReportsAndSettings() {
    const s = appData.state.settings || {};
    $('set-browser-pref').value = s.browserPreference || 'AUTO';
    $('set-max-concurrent').value = String(s.maxConcurrentLiveTabs || 6);
    $('cooldown-count').textContent = String(Object.keys(appData.state.usedIpCooldowns || {}).length);

    const reps = appData.state.runReports || [];
    $('reports-list').innerHTML = reps.length
      ? reps.slice(0, 40).map((r) => `
        <div class="step-row">
          <div><strong>${escapeHtml(r.sessionName)}</strong> · ${escapeHtml(r.modeOrPreset)} · ${escapeHtml(r.targetUrl)}</div>
          <div class="muted">Tabs: ${r.tabsOpened} · Scrolls: ${r.scrolls} · Clicks: ${r.clicks} · ${r.durationSec}s · ${escapeHtml(r.stopReason)}</div>
        </div>
      `).join('')
      : 'No completed runs recorded yet.';
  }

  function renderStepsModal() {
    const listEl = $('steps-editor-list');
    listEl.innerHTML = editingSteps.map((st, idx) => `
      <div class="step-row">
        <span><strong>${idx + 1}.</strong> ${escapeHtml(st.label)}</span>
        <button class="btn-danger btn-rm-step" data-idx="${idx}">Remove</button>
      </div>
    `).join('');
    listEl.querySelectorAll('.btn-rm-step').forEach((b) => {
      b.onclick = () => {
        editingSteps.splice(Number(b.dataset.idx), 1);
        renderStepsModal();
      };
    });
  }

  // Event bindings
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.onclick = () => closeModal(btn.dataset.closeModal);
  });

  $('btn-home-new-auto').onclick = () => switchTab('automation');
  $('btn-cta-launch').onclick = () => switchTab('automation');
  $('auto-preset').onchange = syncSelectedPresetSteps;
  $('auto-mode').onchange = () => {
    $('auto-custom-js-wrap').classList.toggle('hidden', $('auto-mode').value !== 'CUSTOM_JS');
  };

  $('btn-customize-steps').onclick = () => {
    renderStepsModal();
    openModal('modal-steps');
  };
  $('btn-add-step-item').onclick = () => {
    const lbl = String($('new-step-label').value || '').trim();
    if (!lbl) return;
    editingSteps.push({ id: editingSteps.length + 1, label: lbl, optional: false, skippable: false });
    $('new-step-label').value = '';
    renderStepsModal();
  };
  $('btn-save-steps-modal').onclick = () => {
    $('steps-count').textContent = String(editingSteps.length);
    closeModal('modal-steps');
  };

  $('btn-save-as-workflow').onclick = async () => {
    const name = `Custom Workflow ${(appData.state.customWorkflows || []).length + 1}`;
    await api.saveCustomWorkflow({ name, steps: editingSteps });
    populatePresetsDropdown();
    showToast(`Saved "${name}"`);
  };

  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.onclick = () => {
      routingMode = b.dataset.routing;
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      $('routing-pool-controls').classList.toggle('hidden', routingMode === 'DIRECT');
    };
  });

  document.querySelectorAll('[data-my-filter]').forEach((b) => {
    b.onclick = () => {
      activeMyFilter = b.dataset.myFilter;
      document.querySelectorAll('[data-my-filter]').forEach((x) => x.classList.toggle('active', x === b));
      renderProxyScreen();
    };
  });

  document.querySelectorAll('[data-free-filter]').forEach((b) => {
    b.onclick = () => {
      activeFreeFilter = b.dataset.freeFilter;
      document.querySelectorAll('[data-free-filter]').forEach((x) => x.classList.toggle('active', x === b));
      renderProxyScreen();
    };
  });

  $('btn-clear-single-proxy').onclick = () => {
    selectedSingleProxyId = null;
    renderAll();
  };

  $('btn-open-add-proxy').onclick = () => openModal('modal-add-proxy');
  $('btn-auto-open-add-proxy').onclick = () => openModal('modal-add-proxy');
  $('btn-open-bulk-proxy').onclick = () => openModal('modal-bulk-proxy');
  $('btn-auto-open-bulk-proxy').onclick = () => openModal('modal-bulk-proxy');

  $('btn-save-proxy').onclick = async () => {
    const host = $('px-host').value.trim();
    const port = Number($('px-port').value);
    if (!host || !port) return showToast('Enter valid proxy host and port');
    await api.addProxy({
      profileName: $('px-name').value.trim() || `${host}:${port}`,
      section: $('px-section').value,
      protocol: $('px-protocol').value,
      host,
      port,
      username: $('px-user').value.trim(),
      password: $('px-pass').value,
      country: $('px-country').value.trim().toUpperCase(),
      folderName: $('px-folder').value.trim() || 'Other IP',
    });
    closeModal('modal-add-proxy');
    showToast('Proxy added');
  };

  $('btn-pick-txt').onclick = async () => {
    const res = await api.pickProxyTxtFile();
    if (!res.canceled && res.content) {
      $('bulk-text').value = res.content;
    }
  };

  $('btn-run-bulk-import').onclick = async () => {
    const raw = $('bulk-text').value;
    if (!raw.trim()) return showToast('Paste proxies or load a .txt file first');
    const res = await api.bulkImport({
      rawText: raw,
      destination: {
        section: $('bulk-dest').value,
        protocol: $('bulk-proto').value,
        folderName: $('bulk-folder').value.trim() || 'Other IP',
      },
    });
    closeModal('modal-bulk-proxy');
    showToast(`Imported ${res.addedCount} proxies (${res.skippedDuplicates} duplicates skipped)`);
  };

  async function runFreeSync() {
    showToast('Syncing server free proxies...');
    try {
      const res = await api.syncServerFreeProxies();
      showToast(`Synced ${res.count} working free proxies`);
    } catch (e) {
      showToast(`Sync failed: ${e.message}`);
    }
  }
  $('btn-sync-free-proxies').onclick = runFreeSync;
  $('btn-sync-free-home').onclick = runFreeSync;

  $('btn-install-chromium').onclick = async () => {
    const logBox = $('browser-install-log');
    logBox.textContent = 'Downloading Playwright Chromium...\n';
    logBox.classList.remove('hidden');
    const res = await api.installChromium();
    showToast(res.ok ? 'Chromium installed cleanly!' : 'Chromium download failed — see log');
  };

  $('btn-start-automation').onclick = async () => {
    try {
      const spec = buildCurrentAutomationSpec();
      await api.updateOrganicConfig(spec.organic);
      await api.startSession(spec);
      switchTab('sessions');
      showToast('Automation started!');
    } catch (e) {
      showToast(e.message || 'Failed to start automation');
    }
  };

  $('btn-save-schedule-from-auto').onclick = async () => {
    const spec = buildCurrentAutomationSpec();
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    await api.saveSchedule({
      name: `Schedule ${(appData.state.schedules || []).length + 1}`,
      timeHhMm: hhmm,
      repeatMode: 'DAILY',
      enabled: true,
      spec,
    });
    showToast('Saved current automation setup as Schedule!');
  };

  $('btn-save-settings').onclick = async () => {
    await api.updateSettings({
      browserPreference: $('set-browser-pref').value,
      maxConcurrentLiveTabs: Math.max(1, Math.min(12, Number($('set-max-concurrent').value || 6))),
    });
    showToast('Settings saved');
  };

  $('btn-clear-cooldowns').onclick = async () => {
    await api.clearCooldowns();
    showToast('24h IP cooldowns cleared');
  };

  api.onStateUpdated((next) => {
    appData = next;
    renderAll();
  });

  api.onBrowserInstallLog((line) => {
    const logBox = $('browser-install-log');
    logBox.classList.remove('hidden');
    logBox.textContent += `${line}\n`;
    logBox.scrollTop = logBox.scrollHeight;
  });

  api.getAll().then((initial) => {
    appData = initial;
    populatePresetsDropdown();
    const org = initial.state.organicConfig || {};
    $('org-enabled').checked = Boolean(org.enabled);
    $('org-source-mode').value = org.sourceMode || 'MIX';
    $('org-speed').value = String(org.speedMultiplier || 1.0);
    $('org-keywords').value = (org.keywords || []).join(', ');
    renderAll();
  });
})();
