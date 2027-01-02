(function () {
  'use strict';

  const api = window.orbitalApi;
  let appData = null;

  // Navigation & Proxy state
  let activeProxySection = 'MY_PROXY';
  let activeMyFilter = 'MY_ROTATING';
  let activeAutoRoutingTab = null; // 'MY_ROTATING' | 'MY_FIXED' | 'FREE' | 'OTHER:<folder>'
  let activeFreeFilter = 'ACTIVE';
  let selectedSingleProxyId = null;
  let routingMode = 'AUTO'; // AUTO | DIRECT
  let selectedFreeCountries = new Set();
  let schSelectedFreeCountries = new Set();
  const FREE_COUNTRY_DEFAULTS = ['US', 'GB', 'CA', 'AU', 'DE', 'FR', 'NL', 'SG', 'IN', 'JP'];

  // Automation state (Android parity)
  const AUTOMATION_MODES = [
    { id: 'SCROLL_REFRESH', label: 'Scroll + Refresh', caption: 'Scroll & reload' },
    { id: 'DEEP_READER', label: 'Deep Reader', caption: 'Walk full page' },
    { id: 'TAB_SWITCH', label: 'Tab Switch', caption: 'Rotate active tabs' },
    { id: 'SMART_BROWSE', label: 'Smart Browse', caption: 'Click links & browse' },
    { id: 'WORKFLOW', label: 'Workflow', caption: 'Click, fill & extract' },
    { id: 'CUSTOM_JS', label: 'Custom JS', caption: 'Execute custom script' },
  ];
  const SEARCH_ENGINES = ['Google', 'Bing', 'DuckDuckGo', 'Yahoo', 'Brave', 'Startpage'];
  const SOCIAL_PLATFORMS = ['Facebook', 'Instagram', 'X', 'Reddit', 'Pinterest', 'Telegram', 'YouTube', 'LinkedIn'];
  const REPEAT_DAYS = [
    ['Mon', 1], ['Tue', 2], ['Wed', 4], ['Thu', 8], ['Fri', 16], ['Sat', 32], ['Sun', 64],
  ];

  let selectedMode = 'WORKFLOW';
  let selectedPresetId = 'ADS_WALA';
  let selectedCustomWorkflowId = null;
  let editingSteps = [];
  let linkRows = [{ url: '', workflowKey: null }];

  // Active Live Session / Tab Preview state
  let activeNavTab = 'home';
  let activeSessionId = null;
  let activeTabId = null;
  let previewPollingTimer = null;
  let previewFetchBusy = false;
  let lastPreviewUrlSync = '';
  let devFilterCategory = 'ALL';
  let lastPrivacyResults = null;

  // Organic modal draft state
  let organicDraft = null;
  let organicTarget = 'GLOBAL'; // GLOBAL | SCHEDULE

  // Schedule editor modal draft state
  let editingScheduleId = null;
  let schLinkRows = [{ url: '', workflowKey: null }];
  let schRepeatMask = 0; // 0 = Once/Daily depending on schOnce
  let schIsOnce = false;
  let schOrganicDraft = null;
  let bulkLinksTarget = 'AUTO'; // AUTO | SCHEDULE

  let toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function showToast(msg) {
    const el = $('toast-bar');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isNameHideOn() {
    return !appData || !appData.state || !appData.state.settings || appData.state.settings.proxyNameHide !== false;
  }

  function formatProxySubtitle(p) {
    if (!p) return '';
    if (isNameHideOn()) {
      return `${p.country || 'Proxy'} · Name-Hide ON (IP/provider hidden)`;
    }
    return `${p.protocol} · ${p.host}:${p.port}${p.country ? ` · ${p.country}` : ''}${p.lastExitIp ? ` · Exit ${p.lastExitIp}` : ''}`;
  }

  function formatTabProxyLabel(tabEntry) {
    if (!tabEntry) return 'DIRECT';
    return isNameHideOn() ? (tabEntry.proxySafeName || 'DIRECT - own IP') : (tabEntry.proxyLabel || 'DIRECT');
  }

  function formatSpacingMs(ms) {
    const v = Number(ms || 0);
    if (v <= 0) return '—';
    const totalSec = Math.round(v / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m${s > 0 ? ` ${s}s` : ''}`;
  }

  function formatZoneClock(tz) {
    if (!tz) return '';
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    } catch {
      return '';
    }
  }

  function getCommunityUrls() {
    const cfg = (appData && appData.admin && appData.admin.config) || {};
    return {
      telegramUrl: cfg.telegramUrl || 'https://t.me/+d6onBj9_k7gyNTk9',
      youtubeUrl: cfg.youtubeUrl || 'https://www.youtube.com/@BypassEarning',
    };
  }

  function applyThemeFromSettings() {
    const theme = (appData && appData.state && appData.state.settings && appData.state.settings.theme) || 'dark';
    document.body.dataset.theme = theme === 'light' ? 'light' : 'dark';
  }

  function switchTab(tabName) {
    activeNavTab = tabName;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
    if (tabName === 'reports') renderReportsAndSettings();
    if (tabName === 'devices') renderDeviceIsolationScreen();
    if (tabName === 'storage') refreshStorageManager();
    if (tabName === 'logs') refreshLogsTab();
    if (tabName === 'diagnostics') renderPrivacyDiagnosticsScreen();
    if (tabName === 'sessions') {
      startLiveScreenLoop();
      requestLiveFrameNow();
    } else {
      stopLiveScreenLoop();
    }
  }

  function initDottedSlider(prefix) {
    const rangeEl = $(prefix);
    const fillEl = $(`${prefix}-dotted-fill`);
    const dotsEl = $(`${prefix}-dotted-dots`);
    const thumbEl = $(`${prefix}-dotted-thumb`);
    const badgeEl = $(`${prefix}-badge`);
    const minusEl = $(`${prefix}-minus`);
    const plusEl = $(`${prefix}-plus`);
    if (!rangeEl || !dotsEl) return;

    dotsEl.innerHTML = Array.from({ length: 16 }, () => '<span class="dotted-dot"></span>').join('');
    const sync = () => {
      const min = Number(rangeEl.min || 1);
      const max = Number(rangeEl.max || 20);
      const v = Math.max(min, Math.min(max, Number(rangeEl.value || 3)));
      const pct = max > min ? ((v - min) * 100) / (max - min) : 0;
      if (fillEl) fillEl.style.width = `${Math.max(4, pct)}%`;
      if (thumbEl) thumbEl.style.left = `${pct}%`;
      if (badgeEl) badgeEl.textContent = `${v} tab${v === 1 ? '' : 's'}`;
      const dots = dotsEl.querySelectorAll('.dotted-dot');
      dots.forEach((d, idx) => {
        const dotPct = (idx / Math.max(1, dots.length - 1)) * 100;
        d.classList.toggle('inactive', dotPct > pct + 1);
      });
    };
    rangeEl.oninput = sync;
    rangeEl.onchange = sync;
    if (minusEl) minusEl.onclick = () => { rangeEl.value = String(Math.max(1, Number(rangeEl.value) - 1)); sync(); };
    if (plusEl) plusEl.onclick = () => { rangeEl.value = String(Math.min(20, Number(rangeEl.value) + 1)); sync(); };
    rangeEl._syncDotted = sync;
    sync();
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function buildWorkflowOptionsHtml(selectedKey) {
    let html = `<option value="">Use Global Mode</option>`;
    if (appData && appData.workflowPresets) {
      for (const k of Object.keys(appData.workflowPresets)) {
        const p = appData.workflowPresets[k];
        html += `<option value="${escapeHtml(p.id)}" ${selectedKey === p.id ? 'selected' : ''}>${escapeHtml(p.label)} (${p.steps.length})</option>`;
      }
    }
    for (const cw of (appData && appData.state.customWorkflows) || []) {
      const key = `custom:${cw.id}`;
      html += `<option value="${escapeHtml(key)}" ${selectedKey === key ? 'selected' : ''}>[My] ${escapeHtml(cw.name)} (${cw.steps.length})</option>`;
    }
    return html;
  }

  // ==================== LINK ROWS (NEW AUTOMATION + SCHEDULE) ====================
  function renderLinkRows(containerId, rows, countBadgeId, onChange) {
    const wrap = $(containerId);
    if (countBadgeId && $(countBadgeId)) $(countBadgeId).textContent = String(rows.length);
    wrap.innerHTML = rows.map((row, idx) => `
      <div class="link-row-box">
        <div class="link-row-top">
          <input type="text" class="lr-url" data-idx="${idx}" placeholder="Link ${idx + 1}: https://example.com/article" value="${escapeHtml(row.url)}" style="flex:1.4" />
          <select class="lr-wf" data-idx="${idx}" style="flex:1">
            ${buildWorkflowOptionsHtml(row.workflowKey)}
          </select>
          ${rows.length > 1 ? `<button class="btn-danger sm lr-del" data-idx="${idx}">Remove</button>` : ''}
        </div>
      </div>
    `).join('');

    wrap.querySelectorAll('.lr-url').forEach((inp) => {
      inp.oninput = () => {
        rows[Number(inp.dataset.idx)].url = inp.value;
      };
    });
    wrap.querySelectorAll('.lr-wf').forEach((sel) => {
      sel.onchange = () => {
        rows[Number(sel.dataset.idx)].workflowKey = sel.value || null;
        if (onChange) onChange();
      };
    });
    wrap.querySelectorAll('.lr-del').forEach((btn) => {
      btn.onclick = () => {
        rows.splice(Number(btn.dataset.idx), 1);
        renderLinkRows(containerId, rows, countBadgeId, onChange);
      };
    });
  }

  // ==================== 6 MODES & AUTO AGENT FLOW ====================
  function renderModesAndWorkflows() {
    const grid = $('auto-mode-grid');
    grid.innerHTML = AUTOMATION_MODES.map((m) => `
      <button class="mode-card ${selectedMode === m.id ? 'active' : ''}" data-mode="${m.id}">
        <div class="mode-card-title">${escapeHtml(m.label)}</div>
        <div class="mode-card-cap">${escapeHtml(m.caption)}</div>
      </button>
    `).join('');

    grid.querySelectorAll('.mode-card').forEach((btn) => {
      btn.onclick = () => {
        selectedMode = btn.dataset.mode;
        renderModesAndWorkflows();
      };
    });

    const curModeObj = AUTOMATION_MODES.find((m) => m.id === selectedMode) || AUTOMATION_MODES[4];
    $('auto-mode-caption').textContent = curModeObj.label;
    $('auto-workflow-panel').classList.toggle('hidden', selectedMode !== 'WORKFLOW');
    $('auto-custom-js-wrap').classList.toggle('hidden', selectedMode !== 'CUSTOM_JS');

    if (!appData) return;
    const strip = $('auto-preset-cards');
    const presets = Object.values(appData.workflowPresets || {});
    strip.innerHTML = presets.map((p) => {
      const act = !selectedCustomWorkflowId && selectedPresetId === p.id;
      return `
        <button class="preset-card ${act ? 'active' : ''}" data-pid="${escapeHtml(p.id)}">
          <div class="preset-card-name">${escapeHtml(p.label)}</div>
          <div class="preset-card-sub">${p.steps.length} steps</div>
        </button>
      `;
    }).join('');

    strip.querySelectorAll('.preset-card').forEach((b) => {
      b.onclick = () => {
        selectedCustomWorkflowId = null;
        selectedPresetId = b.dataset.pid;
        syncSelectedPresetSteps();
        renderModesAndWorkflows();
      };
    });

    const customList = appData.state.customWorkflows || [];
    const myWrap = $('my-workflows-wrap');
    if (customList.length) {
      myWrap.innerHTML = `
        <div class="muted" style="margin-bottom:5px;"><strong>My Workflows (${customList.length})</strong></div>
        <div class="col-stack">
          ${customList.map((cw) => {
            const act = selectedCustomWorkflowId === cw.id;
            return `
              <div class="step-row ${act ? 'selected' : ''}" style="${act ? 'border-color:var(--primary);background:#fff0f8;' : ''}">
                <div style="cursor:pointer;flex:1" class="cw-select" data-cwid="${escapeHtml(cw.id)}">
                  <strong>${escapeHtml(cw.name)}</strong> · <span class="muted">${cw.steps.length} steps</span>
                </div>
                <div class="row-gap">
                  <button class="btn-soft sm cw-edit" data-cwid="${escapeHtml(cw.id)}">Edit</button>
                  <button class="btn-danger sm cw-del" data-cwid="${escapeHtml(cw.id)}">Delete</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
      myWrap.querySelectorAll('.cw-select').forEach((el) => {
        el.onclick = () => {
          selectedCustomWorkflowId = el.dataset.cwid;
          syncSelectedPresetSteps();
          renderModesAndWorkflows();
        };
      });
      myWrap.querySelectorAll('.cw-edit').forEach((el) => {
        el.onclick = () => {
          selectedCustomWorkflowId = el.dataset.cwid;
          syncSelectedPresetSteps();
          renderStepsModal();
          openModal('modal-steps');
        };
      });
      myWrap.querySelectorAll('.cw-del').forEach((el) => {
        el.onclick = async () => {
          if (selectedCustomWorkflowId === el.dataset.cwid) selectedCustomWorkflowId = null;
          await api.deleteCustomWorkflow(el.dataset.cwid);
          showToast('Custom workflow deleted');
        };
      });
    } else {
      myWrap.innerHTML = '';
    }
  }

  function syncSelectedPresetSteps() {
    if (!appData) return;
    if (selectedCustomWorkflowId) {
      const cw = (appData.state.customWorkflows || []).find((x) => x.id === selectedCustomWorkflowId);
      if (cw) {
        editingSteps = cw.steps.map((s) => ({ ...s }));
        $('auto-preset-summary').textContent = `Custom Workflow: ${cw.name} · ${editingSteps.length} steps`;
        $('steps-count').textContent = String(editingSteps.length);
        return;
      }
      selectedCustomWorkflowId = null;
    }
    const preset = appData.workflowPresets[selectedPresetId] || appData.workflowPresets.ADS_WALA;
    editingSteps = preset.steps.map((s) => ({ ...s }));
    $('auto-preset-summary').textContent = preset.summary;
    $('steps-count').textContent = String(editingSteps.length);
  }

  // ==================== ORGANIC CARD & SETTINGS MODAL ====================
  function renderOrganicCard(org) {
    const enabled = Boolean(org.enabled);
    $('org-enabled').checked = enabled;
    const s = Number(org.mixSearchPct ?? 50);
    const soc = Number(org.mixSocialPct ?? 30);
    const d = Number(org.mixDirectPct ?? 20);
    $('organic-summary-text').textContent = enabled
      ? `${org.sourceMode || 'MIX'} pre-step · Speed ${Number(org.speedMultiplier || 1).toFixed(1)}x · ${(org.keywords || []).length} keywords`
      : 'Disabled (opens target directly)';

    const chips = [
      { id: 'MIX', label: `Mix (${s}/${soc}/${d})` },
      { id: 'SEARCH', label: 'Search' },
      { id: 'SOCIAL', label: 'Social' },
      { id: 'DIRECT', label: 'Direct' },
    ];
    $('org-source-chips').innerHTML = chips.map((c) => `
      <button class="sel-chip ${enabled && org.sourceMode === c.id ? 'active' : ''}" data-orgsrc="${c.id}">${escapeHtml(c.label)}</button>
    `).join('');

    $('org-source-chips').querySelectorAll('.sel-chip').forEach((btn) => {
      btn.onclick = async () => {
        const next = { ...(appData.state.organicConfig || {}), enabled: true, sourceMode: btn.dataset.orgsrc };
        await api.updateOrganicConfig(next);
      };
    });

    if (enabled) {
      const engCnt = (org.searchEngines || SEARCH_ENGINES).length;
      const socCnt = (org.socialPlatforms || SOCIAL_PLATFORMS).length;
      $('org-pills-row').innerHTML = `
        <span class="badge green">Geo-Lock ${org.geoLockEnabled ? 'ON' : 'OFF'}</span>
        <span class="badge">${engCnt} engines · ${socCnt} social · ${Number(org.speedMultiplier || 1).toFixed(2)}x</span>
        <span class="badge">${(org.keywords || []).length} keywords · ${(org.ownSocialUrls || []).length} own social URLs</span>
      `;
    } else {
      $('org-pills-row').innerHTML = '';
    }
  }

  function openOrganicSettingsModal(target = 'GLOBAL', initialCfg = null) {
    organicTarget = target;
    const base = initialCfg || (appData && appData.state.organicConfig) || {};
    organicDraft = JSON.parse(JSON.stringify({
      enabled: false,
      sourceMode: 'MIX',
      mixSearchPct: 50,
      mixSocialPct: 30,
      mixDirectPct: 20,
      searchEngines: [...SEARCH_ENGINES],
      keywords: [],
      socialPlatforms: [...SOCIAL_PLATFORMS],
      ownSocialUrls: [],
      entryVariant: 'RANDOM',
      homepageFirstChancePct: 25,
      speedMultiplier: 1.0,
      returningVisitorChancePct: 25,
      internalLinkClickChancePct: 35,
      bounceRatePct: 35,
      outboundShimEnabled: true,
      utmTaggingEnabled: false,
      dayNightScheduleEnabled: false,
      burstModeEnabled: false,
      zeroGapsGuardEnabled: true,
      geoLockEnabled: false,
      realInputEnabled: true,
      ...base,
    }));
    syncOrganicModalUi();
    openModal('modal-organic-settings');
  }

  function syncOrganicModalUi() {
    const d = organicDraft;
    $('org-w-search').value = String(d.mixSearchPct ?? 50);
    $('org-w-social').value = String(d.mixSocialPct ?? 30);
    $('org-w-direct').value = String(d.mixDirectPct ?? 20);
    $('org-entry-variant').value = d.entryVariant || 'RANDOM';
    $('org-modal-source-mode').value = d.sourceMode || 'MIX';

    $('org-sl-hp').value = String(d.homepageFirstChancePct ?? 25);
    $('lbl-org-hp').textContent = `${$('org-sl-hp').value}%`;
    $('org-sl-speed').value = String(d.speedMultiplier ?? 1.0);
    $('lbl-org-speed').textContent = `${Number($('org-sl-speed').value).toFixed(2)}x`;
    $('org-sl-ret').value = String(d.returningVisitorChancePct ?? 25);
    $('lbl-org-ret').textContent = `${$('org-sl-ret').value}%`;
    $('org-sl-int').value = String(d.internalLinkClickChancePct ?? 35);
    $('lbl-org-int').textContent = `${$('org-sl-int').value}%`;
    $('org-sl-bounce').value = String(d.bounceRatePct ?? 35);
    $('lbl-org-bounce').textContent = `${$('org-sl-bounce').value}%`;

    $('org-sw-shim').checked = d.outboundShimEnabled !== false;
    $('org-sw-utm').checked = Boolean(d.utmTaggingEnabled);
    $('org-sw-daynight').checked = Boolean(d.dayNightScheduleEnabled);
    $('org-sw-burst').checked = Boolean(d.burstModeEnabled);
    $('org-sw-zerogaps').checked = d.zeroGapsGuardEnabled !== false;
    $('org-sw-geolock').checked = Boolean(d.geoLockEnabled);
    $('org-sw-realinput').checked = d.realInputEnabled !== false;

    const engSet = new Set(d.searchEngines || SEARCH_ENGINES);
    $('org-engines-chips').innerHTML = SEARCH_ENGINES.map((e) => `
      <button class="sel-chip ${engSet.has(e) ? 'active' : ''}" data-eng="${e}">${engSet.has(e) ? '✓ ' : ''}${e}</button>
    `).join('');
    $('org-engines-chips').querySelectorAll('.sel-chip').forEach((btn) => {
      btn.onclick = () => {
        const e = btn.dataset.eng;
        if (engSet.has(e)) {
          if (engSet.size > 1) engSet.delete(e);
        } else {
          engSet.add(e);
        }
        d.searchEngines = Array.from(engSet);
        syncOrganicModalUi();
      };
    });

    const socSet = new Set(d.socialPlatforms || SOCIAL_PLATFORMS);
    $('org-social-chips').innerHTML = SOCIAL_PLATFORMS.map((s) => `
      <button class="sel-chip ${socSet.has(s) ? 'active' : ''}" data-soc="${s}">${socSet.has(s) ? '✓ ' : ''}${s}</button>
    `).join('');
    $('org-social-chips').querySelectorAll('.sel-chip').forEach((btn) => {
      btn.onclick = () => {
        const s = btn.dataset.soc;
        if (socSet.has(s)) {
          if (socSet.size > 1) socSet.delete(s);
        } else {
          socSet.add(s);
        }
        d.socialPlatforms = Array.from(socSet);
        syncOrganicModalUi();
      };
    });

    $('org-keywords-chips').innerHTML = (d.keywords || []).map((kw, idx) => `
      <span class="kw-chip">${escapeHtml(kw)} <button class="kw-rm" data-idx="${idx}">×</button></span>
    `).join('');
    $('org-keywords-chips').querySelectorAll('.kw-rm').forEach((b) => {
      b.onclick = () => {
        d.keywords.splice(Number(b.dataset.idx), 1);
        syncOrganicModalUi();
      };
    });

    $('org-own-urls-list').innerHTML = (d.ownSocialUrls || []).map((u, idx) => `
      <div class="step-row">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(u)}</span>
        <button class="btn-danger sm own-rm" data-idx="${idx}">Remove</button>
      </div>
    `).join('');
    $('org-own-urls-list').querySelectorAll('.own-rm').forEach((b) => {
      b.onclick = () => {
        d.ownSocialUrls.splice(Number(b.dataset.idx), 1);
        syncOrganicModalUi();
      };
    });
  }

  function readOrganicDraftInputs() {
    organicDraft.mixSearchPct = Number($('org-w-search').value || 50);
    organicDraft.mixSocialPct = Number($('org-w-social').value || 30);
    organicDraft.mixDirectPct = Number($('org-w-direct').value || 20);
    organicDraft.entryVariant = $('org-entry-variant').value;
    organicDraft.sourceMode = $('org-modal-source-mode').value;
    organicDraft.homepageFirstChancePct = Number($('org-sl-hp').value || 25);
    organicDraft.speedMultiplier = Number($('org-sl-speed').value || 1.0);
    organicDraft.returningVisitorChancePct = Number($('org-sl-ret').value || 25);
    organicDraft.internalLinkClickChancePct = Number($('org-sl-int').value || 35);
    organicDraft.bounceRatePct = Number($('org-sl-bounce').value || 35);
    organicDraft.outboundShimEnabled = $('org-sw-shim').checked;
    organicDraft.utmTaggingEnabled = $('org-sw-utm').checked;
    organicDraft.dayNightScheduleEnabled = $('org-sw-daynight').checked;
    organicDraft.burstModeEnabled = $('org-sw-burst').checked;
    organicDraft.zeroGapsGuardEnabled = $('org-sw-zerogaps').checked;
    organicDraft.geoLockEnabled = $('org-sw-geolock').checked;
    organicDraft.realInputEnabled = $('org-sw-realinput').checked;
    return organicDraft;
  }

  // ==================== AUTOMATION SPEC BUILDER ====================
  function buildCurrentAutomationSpec() {
    const allowedOtherFolders = [];
    document.querySelectorAll('.other-folder-tick').forEach((chk) => {
      if (chk.checked) allowedOtherFolders.push(chk.value);
    });
    const cleanLinks = linkRows
      .map((r) => ({ url: String(r.url || '').trim(), workflowKey: r.workflowKey || null }))
      .filter((r) => r.url);

    return {
      linkEntries: cleanLinks,
      urlsText: cleanLinks.map((r) => r.url).join('\n'),
      mode: selectedMode,
      workflowPresetId: selectedCustomWorkflowId ? `CUSTOM:${selectedCustomWorkflowId}` : selectedPresetId,
      customSteps: editingSteps,
      customJs: $('auto-custom-js').value,
      tabCount: Number($('auto-tabs').value || 3),
      tabMin: Number($('auto-tab-min').value || 2),
      tabMax: Number($('auto-tab-max').value || 6),
      gapMinMin: Number($('auto-gap-min').value || 2),
      gapMaxMin: Number($('auto-gap-max').value || 6),
      autoMode: $('auto-loop-mode').checked,
      autoCycles: Number($('auto-cycles').value || 5),
      autoRestartCycle: $('auto-restart-cycle').checked,
      runWindowMode: $('auto-run-window').value,
      durationMinutes: Number($('auto-duration-mins').value || 60),
      windowStartTime: $('auto-win-start').value.trim() || '10:00',
      windowEndTime: $('auto-win-end').value.trim() || '14:00',
      deviceMix: $('auto-device-mix').value,
      manualPresetId: $('auto-manual-preset').value || '',
      manualWidth: Number($('auto-manual-width').value || 412),
      manualHeight: Number($('auto-manual-height').value || 892),
      visibleBrowser: $('auto-visible-browser').checked,
      refreshMinSec: Number($('auto-refresh-min').value || 25),
      refreshMaxSec: Number($('auto-refresh-max').value || 60),
      scrollMinSec: Number($('auto-scroll-min').value || 4),
      scrollMaxSec: Number($('auto-scroll-max').value || 10),
      smartAutoClick: $('auto-smart-click').checked,
      humanTiming: $('auto-human-timing').checked,
      randomizedWaits: $('auto-rand-waits').checked,
      lowMemoryPause: $('auto-low-mem').checked,
      organic: {
        ...(appData?.state?.organicConfig || {}),
        enabled: $('org-enabled').checked,
      },
      routing: {
        mode: routingMode,
        singleProxyId: selectedSingleProxyId,
        allowMyRotating: $('pool-rotating').checked,
        allowMyFixed: $('pool-fixed').checked,
        allowFree: $('pool-free').checked,
        allowedFreeCountries: Array.from(selectedFreeCountries),
        allowedOtherFolders,
      },
    };
  }

  // ==================== SCHEDULE EDITOR MODAL ====================
  function openScheduleEditor(existing = null, prefillSpec = null) {
    editingScheduleId = existing ? existing.id : null;
    $('sch-modal-title').textContent = existing ? 'Edit Schedule' : 'Add Schedule';

    const baseSpec = existing ? (existing.spec || {}) : (prefillSpec || buildCurrentAutomationSpec());
    $('sch-name').value = existing ? existing.name : `Schedule ${(appData.state.schedules || []).length + 1}`;
    $('sch-enabled').checked = existing ? existing.enabled !== false : true;

    const timingMode = existing
      ? (existing.repeatMode === 'INTERVAL_MINUTES' ? 'INTERVAL' : (existing.isAutoTimeEnabled ? 'AUTO_WINDOW' : 'FIXED'))
      : 'FIXED';
    $('sch-timing-mode').value = timingMode;

    const hhmm = (existing && existing.timeHhMm ? existing.timeHhMm : '09:00').split(':');
    $('sch-hour').value = String(Number(hhmm[0] || 9));
    $('sch-minute').value = String(Number(hhmm[1] || 0));
    $('sch-earliest').value = (existing && existing.earliestStart) || '09:00';
    $('sch-latest').value = (existing && existing.latestStart) || '18:00';
    $('sch-gap-min').value = String((existing && existing.gapMin) || 15);
    $('sch-gap-max').value = String((existing && existing.gapMax) || 45);
    $('sch-interval-mins').value = String((existing && existing.intervalMinutes) || 60);

    schRepeatMask = existing ? Number(existing.repeatMask || 0) : 0;
    schIsOnce = existing ? existing.repeatMode === 'ONCE' : false;

    const initLinks = Array.isArray(baseSpec.linkEntries) && baseSpec.linkEntries.length
      ? baseSpec.linkEntries.map((r) => ({ url: r.url || '', workflowKey: r.workflowKey || null }))
      : String(baseSpec.urlsText || '').split(/[\r\n,]+/).filter(Boolean).map((u) => ({ url: u.trim(), workflowKey: null }));
    schLinkRows = initLinks.length ? initLinks : [{ url: '', workflowKey: null }];

    $('sch-mode').value = baseSpec.mode || 'WORKFLOW';
    $('sch-preset').innerHTML = buildWorkflowOptionsHtml(baseSpec.workflowPresetId || 'ADS_WALA');
    $('sch-preset').value = baseSpec.workflowPresetId || 'ADS_WALA';
    $('sch-custom-js').value = baseSpec.customJs || '';
    $('sch-device-mix').value = baseSpec.deviceMix || 'MIXED';
    populateManualPresetSelect('sch-manual-preset', baseSpec.manualPresetId || '');
    $('sch-manual-width').value = String(baseSpec.manualWidth || 412);
    $('sch-manual-height').value = String(baseSpec.manualHeight || 892);
    $('sch-tabs').value = String(baseSpec.tabCount || 3);
    if ($('sch-tabs')._syncDotted) $('sch-tabs')._syncDotted();
    $('sch-auto-mode').checked = Boolean(baseSpec.autoMode);
    $('sch-visible-browser').checked = Boolean(baseSpec.visibleBrowser);
    $('sch-tab-min').value = String(baseSpec.tabMin || 2);
    $('sch-tab-max').value = String(baseSpec.tabMax || 6);
    $('sch-gap-mode-min').value = String(baseSpec.gapMinMin || 2);
    $('sch-gap-mode-max').value = String(baseSpec.gapMaxMin || 6);
    $('sch-cycles').value = String(baseSpec.autoCycles || 3);
    $('sch-run-window').value = baseSpec.runWindowMode || 'NONE';
    $('sch-duration-mins').value = String(baseSpec.durationMinutes || 60);
    $('sch-win-start').value = baseSpec.windowStartTime || '10:00';
    $('sch-win-end').value = baseSpec.windowEndTime || '14:00';
    $('sch-restart-cycle').checked = baseSpec.autoRestartCycle !== false;
    $('sch-ref-min').value = String(baseSpec.refreshMinSec || 25);
    $('sch-ref-max').value = String(baseSpec.refreshMaxSec || 60);
    $('sch-scr-min').value = String(baseSpec.scrollMinSec || 4);
    $('sch-scr-max').value = String(baseSpec.scrollMaxSec || 10);
    $('sch-smart-click').checked = baseSpec.smartAutoClick !== false;
    $('sch-human-timing').checked = baseSpec.humanTiming !== false;
    $('sch-rand-waits').checked = baseSpec.randomizedWaits !== false;
    $('sch-low-mem').checked = baseSpec.lowMemoryPause !== false;

    schOrganicDraft = JSON.parse(JSON.stringify(baseSpec.organic || appData.state.organicConfig || {}));
    $('sch-org-enabled').checked = Boolean(schOrganicDraft.enabled);
    $('sch-org-mode').value = schOrganicDraft.sourceMode || 'MIX';

    const r = baseSpec.routing || {};
    $('sch-routing-mode').value = r.mode || 'AUTO';
    $('sch-pool-rot').checked = r.allowMyRotating !== false;
    $('sch-pool-fix').checked = r.allowMyFixed !== false;
    $('sch-pool-free').checked = Boolean(r.allowFree);
    schSelectedFreeCountries = new Set(Array.isArray(r.allowedFreeCountries) ? r.allowedFreeCountries.map((c) => String(c).toUpperCase()) : []);
    renderFreeCountryChips('sch-free-countries-wrap', schSelectedFreeCountries, Boolean(r.allowFree));
    const allowedSet = new Set(r.allowedOtherFolders || []);
    $('sch-other-folders-ticks').innerHTML = (appData.state.otherIpFolders || []).map((f) => `
      <label class="tick-chip"><input type="checkbox" class="sch-other-tick" value="${escapeHtml(f)}" ${allowedSet.has(f) ? 'checked' : ''} /> ${escapeHtml(f)}</label>
    `).join('');

    syncScheduleModalVisibility();
    renderScheduleRepeatChips();
    renderLinkRows('sch-links-list', schLinkRows, 'sch-links-count');
    openModal('modal-schedule-editor');
  }

  function syncScheduleModalVisibility() {
    const tm = $('sch-timing-mode').value;
    $('sch-fixed-time-row').classList.toggle('hidden', tm !== 'FIXED');
    $('sch-auto-win-row').classList.toggle('hidden', tm !== 'AUTO_WINDOW');
    $('sch-interval-row').classList.toggle('hidden', tm !== 'INTERVAL');
    $('sch-custom-js-wrap').classList.toggle('hidden', $('sch-mode').value !== 'CUSTOM_JS');
    $('sch-manual-device-wrap').classList.toggle('hidden', $('sch-device-mix').value !== 'MANUAL');
    $('sch-auto-mode-box').classList.toggle('hidden', !$('sch-auto-mode').checked);
    const rw = $('sch-run-window').value;
    $('sch-duration-wrap').classList.toggle('hidden', rw !== 'DURATION');
    $('sch-timewindow-wrap').classList.toggle('hidden', rw !== 'TIME_WINDOW');
    $('sch-pool-ticks').classList.toggle('hidden', $('sch-routing-mode').value === 'DIRECT');
    $('sch-other-folders-ticks').classList.toggle('hidden', $('sch-routing-mode').value === 'DIRECT');
    $('sch-proxy-btns-row').classList.toggle('hidden', $('sch-routing-mode').value === 'DIRECT');
    const schShowCountries = $('sch-routing-mode').value !== 'DIRECT' && $('sch-pool-free').checked;
    $('sch-free-countries-wrap').classList.toggle('hidden', !schShowCountries);
  }

  function renderFreeCountryChips(wrapId, selectedSet, isVisible) {
    const wrap = $(wrapId);
    if (!wrap) return;
    wrap.classList.toggle('hidden', !isVisible);
    const proxies = (appData && appData.state && appData.state.proxies) || [];
    const dynamicCountries = proxies
      .filter((p) => p.section === 'FREE' && (p.country || p.countryCode) && String(p.country || p.countryCode).trim().length >= 2)
      .map((p) => String(p.country || p.countryCode).trim().toUpperCase());
    const allCountries = Array.from(new Set([...FREE_COUNTRY_DEFAULTS, ...dynamicCountries, ...selectedSet]));
    const allActive = selectedSet.size === 0;
    wrap.innerHTML = `<span class="muted" style="font-size:11px;align-self:center;margin-right:4px;">Free Countries:</span>` +
      `<button type="button" class="sel-chip ${allActive ? 'active' : ''}" data-free-country="ALL">All</button>` +
      allCountries.map((cc) => `<button type="button" class="sel-chip ${selectedSet.has(cc) ? 'active' : ''}" data-free-country="${escapeHtml(cc)}">${escapeHtml(cc)}</button>`).join('');
    wrap.querySelectorAll('[data-free-country]').forEach((btn) => {
      btn.onclick = () => {
        const cc = btn.dataset.freeCountry;
        if (cc === 'ALL') {
          selectedSet.clear();
        } else if (selectedSet.has(cc)) {
          selectedSet.delete(cc);
        } else {
          selectedSet.add(cc);
        }
        renderFreeCountryChips(wrapId, selectedSet, isVisible);
      };
    });
  }

  function renderScheduleRepeatChips() {
    const wrap = $('sch-repeat-chips');
    const dailySelected = !schIsOnce && schRepeatMask === 0;
    let html = `
      <button class="sel-chip ${schIsOnce ? 'active' : ''}" data-rep="ONCE">Once</button>
      <button class="sel-chip ${dailySelected ? 'active' : ''}" data-rep="DAILY">Every Day</button>
    `;
    for (const [lbl, bit] of REPEAT_DAYS) {
      const act = (schRepeatMask & bit) !== 0;
      html += `<button class="sel-chip ${act ? 'active' : ''}" data-bit="${bit}">${lbl}</button>`;
    }
    wrap.innerHTML = html;

    wrap.querySelectorAll('.sel-chip').forEach((btn) => {
      btn.onclick = () => {
        if (btn.dataset.rep === 'ONCE') {
          schIsOnce = true;
          schRepeatMask = 0;
        } else if (btn.dataset.rep === 'DAILY') {
          schIsOnce = false;
          schRepeatMask = 0;
        } else {
          const bit = Number(btn.dataset.bit);
          schIsOnce = false;
          schRepeatMask = (schRepeatMask & bit) ? (schRepeatMask & ~bit) : (schRepeatMask | bit);
        }
        renderScheduleRepeatChips();
      };
    });
  }

  // ==================== RENDER ALL ====================
  function renderAll() {
    if (!appData) return;
    const { state, runtime, browser, systemInfo } = appData;
    const stats = state.settings.stats || {};

    $('stat-sessions').textContent = String(stats.sessions || 0);
    $('stat-tabs').textContent = String(stats.tabsOpened || 0);
    $('stat-scrolls').textContent = String(stats.scrolls || 0);
    $('stat-clicks').textContent = String(stats.clicks || 0);
    $('stat-schedules').textContent = String((state.schedules || []).length);

    if (systemInfo) {
      const ramLine = `RAM: ${systemInfo.ramUsedPct}% used (${systemInfo.freeMemMb} MB free / ${systemInfo.totalMemMb} MB)`;
      $('sidebar-ram-status').textContent = ramLine;
      if ($('reports-ram-badge')) $('reports-ram-badge').textContent = ramLine;
    }
    $('sidebar-browser-status').textContent = browser.found
      ? `Browser Ready: ${browser.label}`
      : 'No Chrome/Chromium found';
    $('home-browser-detail').textContent = browser.found
      ? `Ready: ${browser.label} — built-in isolated Chromium is active.`
      : 'No bundled or system Chromium found. Click "Install Chromium".';
    $('home-engine-ready-badge').classList.toggle('hidden', !browser.found);
    $('btn-install-chromium').classList.toggle('hidden', Boolean(browser.found));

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
    renderFreeCountryChips('routing-free-countries-wrap', selectedFreeCountries, routingMode !== 'DIRECT' && $('pool-free').checked);
    populateManualPresetSelect('auto-manual-preset', $('auto-manual-preset').value || '');
    $('auto-manual-device-wrap').classList.toggle('hidden', $('auto-device-mix').value !== 'MANUAL');

    applyThemeFromSettings();
    renderAdminAndWelcome();
    if (activeNavTab === 'devices') renderDeviceIsolationScreen();
    if (activeNavTab === 'diagnostics') renderPrivacyDiagnosticsScreen();

    const single = selectedSingleProxyId ? proxies.find((p) => p.id === selectedSingleProxyId) : null;
    if (single) {
      const singleLabel = isNameHideOn() ? `${single.profileName}${single.country ? ` (${single.country})` : ''}` : `${single.profileName} (${single.host}:${single.port})`;
      $('single-proxy-banner').textContent = `Single Proxy Active: ${singleLabel} — tap proxy again or Use Auto Pool to return`;
      $('single-proxy-banner').classList.remove('hidden');
      $('btn-clear-single-proxy').classList.remove('hidden');
    } else {
      $('single-proxy-banner').classList.add('hidden');
      $('btn-clear-single-proxy').classList.add('hidden');
    }

    renderAutomationRoutingProxies(proxies, state.otherIpFolders || ['Other IP']);
    renderOrganicCard(state.organicConfig || {});
    renderModesAndWorkflows();
    renderProxyScreen();
    renderSessionsScreen();
    renderSchedulesScreen();
    renderReportsAndSettings();
  }

  function renderAdminAndWelcome() {
    if (!appData) return;
    const settings = appData.state.settings || {};
    const admin = appData.admin || {};
    const gate = admin.gate || { mode: 'ALLOW' };
    const gateOverlay = $('admin-gate-overlay');
    const welcomeOverlay = $('welcome-overlay');

    if (gate.mode && gate.mode !== 'ALLOW') {
      gateOverlay.classList.remove('hidden');
      welcomeOverlay.classList.add('hidden');
      $('admin-gate-kicker').textContent = gate.mode === 'FORCE_UPDATE' ? 'MANDATORY UPDATE REQUIRED' : (gate.mode === 'MAINTENANCE' ? 'REMOTE MAINTENANCE' : 'VERSION BLOCKED');
      $('admin-gate-title').textContent = gate.title || 'Access Restricted';
      $('admin-gate-message').textContent = gate.message || 'Please update or wait for maintenance to finish.';
      const dlBtn = $('btn-admin-gate-download');
      if (gate.downloadUrl) {
        dlBtn.classList.remove('hidden');
        dlBtn.onclick = () => api.openExternal(gate.downloadUrl);
      } else {
        dlBtn.classList.add('hidden');
      }
      $('btn-admin-gate-tg').onclick = () => api.openExternal(getCommunityUrls().telegramUrl);
      return;
    }

    gateOverlay.classList.add('hidden');
    if (!settings.hasCompletedWelcome) {
      welcomeOverlay.classList.remove('hidden');
    } else {
      welcomeOverlay.classList.add('hidden');
    }

    const notif = admin.config && admin.config.notification;
    if (notif && notif.enabled && notif.seenKey && notif.seenKey !== settings.seenAdminNotificationKey) {
      $('admin-notif-title').textContent = notif.title || 'Announcement';
      $('admin-notif-text').textContent = notif.text || '';
      const openBtn = $('btn-admin-notif-open');
      if (notif.url) {
        openBtn.classList.remove('hidden');
        openBtn.onclick = () => {
          api.openExternal(notif.url);
          api.updateSettings({ seenAdminNotificationKey: notif.seenKey });
          closeModal('modal-admin-notif');
        };
      } else {
        openBtn.classList.add('hidden');
      }
      $('btn-admin-notif-close').onclick = () => {
        api.updateSettings({ seenAdminNotificationKey: notif.seenKey });
        closeModal('modal-admin-notif');
      };
      openModal('modal-admin-notif');
    }
  }

  function populateManualPresetSelect(selectId, selectedId = '') {
    const sel = $(selectId);
    if (!sel) return;
    const list = (appData && appData.devicePresets) || [];
    const curVal = selectedId || sel.value || (list[0] ? list[0].id : '');
    sel.innerHTML = list.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${p.category} · ${p.width}×${p.height})</option>`).join('');
    if (curVal) sel.value = curVal;
  }

  function renderAutomationRoutingProxies(proxies, folders) {
    const tabsEl = $('auto-routing-view-tabs');
    const listEl = $('auto-routing-proxy-list');
    if (!tabsEl || !listEl) return;

    const rotList = proxies.filter((p) => p.section === 'MY_ROTATING');
    const fixList = proxies.filter((p) => p.section === 'MY_FIXED');
    const freeList = proxies.filter((p) => p.section === 'FREE' && p.lastTestStatus !== 'BLACKLISTED');
    const tabDefs = [
      { id: 'MY_ROTATING', label: `My Rotating (${rotList.length})`, items: rotList },
      { id: 'MY_FIXED', label: `My Fixed / Sticky (${fixList.length})`, items: fixList },
      { id: 'FREE', label: `Free Proxy (${freeList.length})`, items: freeList },
      ...folders.map((f) => {
        const items = proxies.filter((p) => p.section === 'OTHER_IP' && (p.folderName || 'Other IP') === f);
        return { id: `OTHER:${f}`, label: `${f} (${items.length})`, items };
      }),
    ];

    if (!activeAutoRoutingTab || !tabDefs.some((t) => t.id === activeAutoRoutingTab)) {
      const firstNonEmpty = tabDefs.find((t) => t.items.length > 0);
      activeAutoRoutingTab = firstNonEmpty ? firstNonEmpty.id : 'MY_ROTATING';
    }

    tabsEl.innerHTML = tabDefs.map((t) =>
      `<button type="button" class="subtab-btn ${activeAutoRoutingTab === t.id ? 'active' : ''}" data-artab="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`
    ).join('');
    tabsEl.querySelectorAll('.subtab-btn').forEach((b) => {
      b.onclick = () => {
        activeAutoRoutingTab = b.dataset.artab;
        renderAutomationRoutingProxies(proxies, folders);
      };
    });

    const activeDef = tabDefs.find((t) => t.id === activeAutoRoutingTab) || tabDefs[0];
    const items = activeDef ? activeDef.items : [];
    if (!items.length) {
      listEl.innerHTML = `<div class="muted" style="padding:10px 12px;">Is section mein abhi koi proxy nahi hai. Neeche <strong>+ Add Proxy</strong> ya <strong>Bulk Add</strong> se add karein.</div>`;
      return;
    }

    listEl.innerHTML = items.map((p) => {
      const isSel = selectedSingleProxyId === p.id;
      const badgeCls = p.lastTestStatus === 'REACHABLE' ? 'green' : (p.lastTestStatus === 'UNTESTED' ? 'amber' : 'red');
      const statusText = p.lastLatencyMs ? `${p.lastTestStatus} (${p.lastLatencyMs}ms)` : p.lastTestStatus;
      const tplBadge = p.sessionUsernameTemplate ? '<span class="badge">Session Template</span>' : '';
      const disabledBadge = !p.enabled ? '<span class="badge red">Disabled</span>' : '';
      const canEdit = p.source !== 'SERVER_FREE';
      return `
        <div class="proxy-row ${isSel ? 'selected' : ''}" data-arpid="${escapeHtml(p.id)}" style="cursor:pointer;">
          <div style="min-width:0;">
            <strong>${escapeHtml(p.profileName)}</strong>
            <span class="badge">${escapeHtml(p.protocol || 'HTTP')}</span>
            ${tplBadge}
            ${disabledBadge}
            ${isSel ? '<span class="badge green">Single Proxy</span>' : ''}
            <div class="muted">${escapeHtml(formatProxySubtitle(p))}</div>
          </div>
          <div class="row-gap">
            <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>
            <button type="button" class="btn-soft sm btn-ar-test" data-pid="${escapeHtml(p.id)}">Test</button>
            ${canEdit ? `<button type="button" class="btn-soft sm btn-ar-edit" data-pid="${escapeHtml(p.id)}">Edit</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.proxy-row').forEach((row) => {
      row.onclick = (e) => {
        if (e.target.closest('button')) return;
        const pid = row.dataset.arpid;
        selectedSingleProxyId = (selectedSingleProxyId === pid) ? null : pid;
        renderAll();
        showToast(selectedSingleProxyId ? 'Single proxy selected' : 'Returned to Auto Pool');
      };
    });
    listEl.querySelectorAll('.btn-ar-test').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        btn.textContent = 'Testing...';
        btn.disabled = true;
        try {
          const res = await Promise.race([
            api.testProxy(btn.dataset.pid),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Test timeout (18s)')), 18000)),
          ]);
          showToast(`${res.status}: ${res.message}`);
        } catch (err) {
          showToast(`Test error: ${err && err.message ? err.message : err}`);
        } finally {
          btn.disabled = false;
          btn.textContent = 'Test';
        }
      };
    });
    listEl.querySelectorAll('.btn-ar-edit').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const target = proxies.find((x) => x.id === btn.dataset.pid);
        if (target) openAddProxyModal(target);
      };
    });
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

    if ($('px-name-hide-toggle')) {
      $('px-name-hide-toggle').checked = isNameHideOn();
    }

    const filtered = getFilteredProxiesForView();
    const listEl = $('proxy-list-container');
    if (!filtered.length) {
      listEl.innerHTML = `<div class="muted" style="padding:18px;text-align:center;">No proxies in this view yet. Add or Bulk Import above.</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((p) => {
      const isSel = selectedSingleProxyId === p.id;
      const badgeCls = p.lastTestStatus === 'REACHABLE' ? 'green' : (p.lastTestStatus === 'UNTESTED' ? 'amber' : 'red');
      const statusText = p.lastLatencyMs ? `${p.lastTestStatus} (${p.lastLatencyMs}ms)` : p.lastTestStatus;
      const slowBadge = (p.lastTestStatus === 'REACHABLE' && Number(p.lastLatencyMs || 0) > 3500)
        ? '<span class="badge amber">Slow</span>'
        : '';
      const canEdit = p.source !== 'SERVER_FREE';
      const tplBadge = p.sessionUsernameTemplate ? '<span class="badge">Session Template</span>' : '';
      return `
        <div class="proxy-row ${isSel ? 'selected' : ''}" data-pid="${escapeHtml(p.id)}">
          <div>
            <strong>${escapeHtml(p.profileName)}</strong> <span class="badge">${escapeHtml(p.protocol || 'HTTP')}</span> ${tplBadge} ${isSel ? '<span class="badge">Selected</span>' : ''} ${slowBadge}
            <div class="muted">${escapeHtml(formatProxySubtitle(p))}</div>
          </div>
          <div class="row-gap">
            <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>
            <button class="btn-soft sm btn-test-proxy" data-pid="${escapeHtml(p.id)}">Test</button>
            ${canEdit ? `<button class="btn-soft sm btn-edit-proxy" data-pid="${escapeHtml(p.id)}">Edit</button>` : ''}
            <button class="btn-danger sm btn-del-proxy" data-pid="${escapeHtml(p.id)}">Delete</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.proxy-row').forEach((row) => {
      row.onclick = (e) => {
        if (e.target.closest('button')) return;
        const pid = row.dataset.pid;
        selectedSingleProxyId = (selectedSingleProxyId === pid) ? null : pid;
        renderAll();
        showToast(selectedSingleProxyId ? 'Single proxy selected' : 'Returned to Auto Pool');
      };
    });
    listEl.querySelectorAll('.btn-test-proxy').forEach((btn) => {
      btn.onclick = async () => {
        btn.textContent = 'Testing...';
        btn.disabled = true;
        try {
          const res = await Promise.race([
            api.testProxy(btn.dataset.pid),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Test timeout (18s)')), 18000)),
          ]);
          showToast(`${res.status}: ${res.message}`);
        } catch (err) {
          showToast(`Test error: ${err && err.message ? err.message : err}`);
        } finally {
          btn.disabled = false;
          btn.textContent = 'Test';
        }
      };
    });
    listEl.querySelectorAll('.btn-edit-proxy').forEach((btn) => {
      btn.onclick = () => {
        const target = (appData && appData.state && appData.state.proxies || []).find((x) => x.id === btn.dataset.pid);
        if (target) openAddProxyModal(target);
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

  function getFilteredProxiesForView() {
    const proxies = (appData && appData.state.proxies) || [];
    if (activeProxySection === 'MY_PROXY') {
      return proxies.filter((p) => p.section === activeMyFilter);
    }
    if (activeProxySection === 'FREE') {
      return proxies.filter((p) => {
        if (p.section !== 'FREE') return false;
        if (activeFreeFilter === 'ACTIVE') return p.lastTestStatus === 'REACHABLE';
        if (activeFreeFilter === 'SLOW') return p.lastTestStatus === 'REACHABLE' && Number(p.lastLatencyMs || 0) > 3500;
        if (activeFreeFilter === 'BLACKLISTED') return p.lastTestStatus === 'BLACKLISTED';
        return p.lastTestStatus !== 'REACHABLE' && p.lastTestStatus !== 'BLACKLISTED';
      });
    }
    if (activeProxySection.startsWith('OTHER:')) {
      const folder = activeProxySection.slice(6);
      return proxies.filter((p) => p.section === 'OTHER_IP' && (p.folderName || 'Other IP') === folder);
    }
    return [];
  }

  function formatBytesShort(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    const kb = b / 1024;
    if (kb < 1024) return `${Math.round(kb)} KB`;
    return `${(kb / 1024).toFixed(1)} MB`;
  }

  function formatRuntimeMmSs(startedAtMs) {
    const sec = Math.max(0, Math.floor((Date.now() - Number(startedAtMs || Date.now())) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function renderSessionsScreen() {
    const sessions = (appData && appData.runtime && appData.runtime.sessions) || [];
    const el = $('sessions-container');
    const viewerCard = $('live-viewer-card');
    const logsWrap = $('tech-logs-wrap');
    const ramPct = (appData && appData.systemInfo && appData.systemInfo.ramUsedPct) || 0;

    if (!sessions.length) {
      activeSessionId = null;
      activeTabId = null;
      el.innerHTML = '<div class="card muted">No sessions launched yet. Start an automation to view live interactive tabs here.</div>';
      viewerCard.classList.add('hidden');
      logsWrap.classList.add('hidden');
      return;
    }

    let curSes = sessions.find((s) => s.id === activeSessionId)
      || sessions.find((s) => s.status === 'RUNNING')
      || sessions[0];
    activeSessionId = curSes.id;

    const tabs = curSes.tabs || [];
    let curTab = tabs.find((t) => t.id === activeTabId)
      || tabs.find((t) => !String(t.status).includes('Wiped') && !String(t.status).includes('Closed'))
      || tabs[0]
      || null;
    activeTabId = curTab ? curTab.id : null;

    const sessionPillsHtml = sessions.length > 1 ? `
      <div class="row-gap" style="margin-bottom:8px;">
        ${sessions.map((s) => `
          <button class="sel-chip ses-pick ${s.id === curSes.id ? 'active' : ''}" data-sid="${escapeHtml(s.id)}">
            ${escapeHtml(s.name)} (${escapeHtml(s.status)})
          </button>
        `).join('')}
      </div>
    ` : '';

    el.innerHTML = `
      ${sessionPillsHtml}
      <div class="card" style="margin-bottom:0;">
        <div class="card-head-row">
          <div>
            <h3>${escapeHtml(curSes.name)} <span class="badge ${curSes.status === 'RUNNING' ? 'green' : ''}">${escapeHtml(curSes.status)}</span></h3>
            <div class="muted">${escapeHtml(curSes.targetUrl)} · ${escapeHtml(curSes.statusMessage)}</div>
          </div>
          <div class="row-gap">
            ${curSes.status === 'RUNNING' ? `
              <button class="btn-gradient sm btn-ses-add-tab" data-sid="${escapeHtml(curSes.id)}">+ Add Tab</button>
              <button class="btn-soft sm btn-ses-privacy" data-sid="${escapeHtml(curSes.id)}">Privacy Check</button>
              <button class="btn-soft sm btn-ses-netdiag" data-sid="${escapeHtml(curSes.id)}">Net Diag</button>
              <button class="btn-soft sm btn-ses-mixsheet" data-sid="${escapeHtml(curSes.id)}">Mix Sheet</button>
              <button class="btn-soft sm btn-stop-ses" data-sid="${escapeHtml(curSes.id)}">Stop</button>
            ` : ''}
            <button class="btn-danger sm btn-del-ses" data-sid="${escapeHtml(curSes.id)}">Delete Session</button>
          </div>
        </div>

        <div class="run-report-grid">
          <div class="run-tile"><div class="run-tile-val">${tabs.length}</div><div class="run-tile-lbl">Tabs</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.refreshes || 0}</div><div class="run-tile-lbl">Refreshes</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.scrolls}</div><div class="run-tile-lbl">Scrolls</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.clicks}</div><div class="run-tile-lbl">Clicks</div></div>
          <div class="run-tile"><div class="run-tile-val" id="live-ses-runtime">${formatRuntimeMmSs(curSes.startedAtMs)}</div><div class="run-tile-lbl">Runtime</div></div>
          <div class="run-tile"><div class="run-tile-val">${formatBytesShort(curSes.dataBytes)}</div><div class="run-tile-lbl">Data</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.errors}</div><div class="run-tile-lbl">Errors</div></div>
          <div class="run-tile"><div class="run-tile-val">${ramPct}%</div><div class="run-tile-lbl">RAM</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.cycles}</div><div class="run-tile-lbl">Cycles</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.tabsOpened}</div><div class="run-tile-lbl">Total Tabs</div></div>
          <div class="run-tile"><div class="run-tile-val">${formatSpacingMs(curSes.lastSpacingMs)}</div><div class="run-tile-lbl">Spacing</div></div>
          <div class="run-tile"><div class="run-tile-val">${curSes.slowdownEvents || 0}/${curSes.backoffEvents || 0}</div><div class="run-tile-lbl">Slow/Backoff</div></div>
        </div>

        ${curSes.status === 'RUNNING' ? `
          <div class="row-gap small-mt" style="background:var(--card-inner);padding:9px 12px;border-radius:14px;border:1px solid var(--border);">
            <strong style="font-size:12.5px;margin-right:auto;">Global Multi-Tab Controls (${tabs.length} tabs)</strong>
            <button class="btn-soft sm btn-ses-verifyips" data-sid="${escapeHtml(curSes.id)}">Verify All IPs</button>
            <button class="btn-soft sm btn-ses-rotate" data-sid="${escapeHtml(curSes.id)}">Rotate All</button>
            <button class="btn-soft sm btn-ses-refresh" data-sid="${escapeHtml(curSes.id)}">Refresh All</button>
          </div>
        ` : ''}

        <div class="tab-strip-row small-mt">
          ${tabs.length ? tabs.map((t, idx) => {
            const ipBadge = t.ipState === 'VERIFIED'
              ? '<span class="badge green">VERIFIED</span>'
              : (t.ipState === 'PROVISIONAL' ? '<span class="badge amber">PROVISIONAL</span>' : '<span class="badge">DIRECT</span>');
            const zoneClock = formatZoneClock(t.timezone);
            return `
            <div class="tab-strip-card ${curTab && t.id === curTab.id ? 'active' : ''}" data-tid="${escapeHtml(t.id)}">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:nowrap;">
                <div class="row-gap" style="flex-wrap:nowrap;min-width:0;">
                  <div class="tab-num-circle">${idx + 1}</div>
                  <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.title)}</strong>
                </div>
                <span class="badge">${formatBytesShort(t.dataBytes)}</span>
              </div>
              <div class="row-gap" style="margin:2px 0;">${ipBadge} <span class="muted">${escapeHtml(t.viewportLabel || t.category)}</span></div>
              <div class="muted">${escapeHtml(formatTabProxyLabel(t))}</div>
              <div class="muted">Device: ${escapeHtml(t.deviceName || 'Selecting preset...')}</div>
              <div class="muted">Exit IP: <strong>${escapeHtml(t.exitIp)}</strong> ${t.country ? `· ${escapeHtml(t.country)}` : ''}</div>
              <div class="muted">${zoneClock ? `${escapeHtml(zoneClock)} · ` : ''}${escapeHtml(t.timezone || '-')} · ${escapeHtml(t.locale || '-')}</div>
              <div style="color:var(--primary);font-weight:700;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.stepLabel)}</div>
              <div class="row-gap" style="margin-top:4px;">
                <button class="btn-soft sm btn-tab-inspect" data-tid="${escapeHtml(t.id)}">Inspect JS</button>
                <button class="btn-soft sm btn-tab-netdiag" data-tid="${escapeHtml(t.id)}">Net Diag</button>
                <button class="btn-danger sm btn-tab-wipe" data-tid="${escapeHtml(t.id)}" title="Wipe &amp; close tab">✕ Wipe</button>
              </div>
            </div>
          `;
          }).join('') : `<div class="muted" style="padding:12px 14px;background:var(--card-inner);border:1px solid var(--border);border-radius:12px;width:100%;">No active tabs on screen (${escapeHtml(curSes.statusMessage || 'waiting / wiped')}). Wiped or failed tabs are removed automatically.</div>`}
        </div>
      </div>
    `;

    el.querySelectorAll('.ses-pick').forEach((b) => {
      b.onclick = () => {
        activeSessionId = b.dataset.sid;
        activeTabId = null;
        renderSessionsScreen();
        requestLiveFrameNow();
      };
    });
    el.querySelectorAll('.tab-strip-card').forEach((card) => {
      card.onclick = () => {
        activeTabId = card.dataset.tid;
        lastPreviewUrlSync = '';
        renderSessionsScreen();
        requestLiveFrameNow();
      };
    });
    el.querySelectorAll('.btn-tab-inspect').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        activeTabId = b.dataset.tid;
        runLiveViewerAction('inspect');
      };
    });
    el.querySelectorAll('.btn-tab-netdiag').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const picked = tabs.find((x) => x.id === b.dataset.tid) || curTab;
        const zoneClock = picked ? formatZoneClock(picked.timezone) : '';
        const verifyTime = picked && picked.lastVerifyAtMs ? new Date(picked.lastVerifyAtMs).toLocaleTimeString() : 'Never';
        const items = [
          ['Session Status', curSes.status],
          ['Tab / Mode', picked ? `${picked.title} · ${picked.ipState || 'DIRECT'}` : '-'],
          ['Routing Summary', picked ? formatTabProxyLabel(picked) : 'DIRECT'],
          ['Verified Exit IP', picked ? `${picked.exitIp} (${picked.country || '-'})` : '-'],
          ['Verify Path', picked ? (picked.verifyPath || 'Pending') : '-'],
          ['Verify Endpoint', picked && picked.verifyEndpoint ? `${picked.verifyEndpoint}${picked.verifyMs ? ` (${picked.verifyMs}ms)` : ''}` : 'None yet'],
          ['Last Verify Attempt', verifyTime],
          ['Verify Errors', picked && picked.verifyError ? picked.verifyError : 'None'],
          ['DNS & WebRTC Policy', 'disable_non_proxied_udp + AsyncDns OFF'],
          ['Timezone / Local Time', picked ? `${zoneClock ? `${zoneClock} · ` : ''}${picked.timezone} · ${picked.locale}` : '-'],
          ['Tab / Session Data', `${picked ? formatBytesShort(picked.dataBytes) : '0 B'} / ${formatBytesShort(curSes.dataBytes)}`],
        ];
        $('env-check-verdict').textContent = 'Network Diagnostics';
        $('env-check-verdict').className = 'badge';
        $('env-check-grid').innerHTML = items.map(([k, v]) => `
          <div class="env-cell"><strong style="color:var(--primary);">${escapeHtml(k)}</strong><div>${escapeHtml(v)}</div></div>
        `).join('');
        openModal('modal-env-check');
      };
    });
    el.querySelectorAll('.btn-tab-wipe').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        activeTabId = b.dataset.tid;
        await runLiveViewerAction('close');
        showToast('Tab profile wiped & closed');
      };
    });
    el.querySelectorAll('.btn-ses-add-tab').forEach((b) => {
      b.onclick = async () => {
        try { await api.addLiveTab(b.dataset.sid); showToast('Opening fresh isolated tab...'); }
        catch (e) { showToast(e.message || 'Failed to add tab'); }
      };
    });
    el.querySelectorAll('.btn-ses-verifyips').forEach((b) => {
      b.onclick = async () => {
        showToast('Verifying exit IP on active tabs...');
        const r = await api.verifyAllSessionIps(b.dataset.sid);
        showToast(`Verified ${r.count} active tab(s)`);
      };
    });
    el.querySelectorAll('.btn-ses-privacy').forEach((b) => b.onclick = () => runLiveViewerAction('inspect'));
    el.querySelectorAll('.btn-ses-netdiag').forEach((b) => {
      b.onclick = () => {
        const verifyTime = curTab && curTab.lastVerifyAtMs ? new Date(curTab.lastVerifyAtMs).toLocaleTimeString() : 'Never';
        const items = [
          ['Session Status', curSes.status],
          ['Routing Summary', curTab ? formatTabProxyLabel(curTab) : 'DIRECT'],
          ['Verified Exit IP', curTab ? `${curTab.exitIp} (${curTab.country || '-'})` : '-'],
          ['Verify Path', curTab ? (curTab.verifyPath || 'Pending') : '-'],
          ['Verify Endpoint', curTab && curTab.verifyEndpoint ? `${curTab.verifyEndpoint}${curTab.verifyMs ? ` (${curTab.verifyMs}ms)` : ''}` : 'None yet'],
          ['Last Verify Attempt', verifyTime],
          ['Verify Errors', curTab && curTab.verifyError ? curTab.verifyError : 'None'],
          ['DNS & WebRTC Policy', 'disable_non_proxied_udp + AsyncDns OFF'],
          ['Timezone / Locale', curTab ? `${curTab.timezone} · ${curTab.locale}` : '-'],
          ['Total Session Data', formatBytesShort(curSes.dataBytes)],
        ];
        $('env-check-verdict').textContent = 'Network Diagnostics';
        $('env-check-verdict').className = 'badge';
        $('env-check-grid').innerHTML = items.map(([k, v]) => `
          <div class="env-cell"><strong style="color:var(--primary);">${escapeHtml(k)}</strong><div>${escapeHtml(v)}</div></div>
        `).join('');
        openModal('modal-env-check');
      };
    });
    el.querySelectorAll('.btn-ses-mixsheet').forEach((b) => {
      b.onclick = () => {
        const items = tabs.map((t, i) => [
          `Tab ${i + 1} (${t.country || '-'})`,
          `${t.deviceName || 'Preset'} · ${t.exitIp} · ${t.status}`,
        ]);
        $('env-check-verdict').textContent = 'Session Mix Sheet';
        $('env-check-verdict').className = 'badge';
        $('env-check-grid').innerHTML = items.map(([k, v]) => `
          <div class="env-cell"><strong style="color:var(--primary);">${escapeHtml(k)}</strong><div>${escapeHtml(v)}</div></div>
        `).join('');
        openModal('modal-env-check');
      };
    });
    el.querySelectorAll('.btn-ses-rotate').forEach((b) => { b.onclick = () => api.rotateAllTabs(b.dataset.sid); });
    el.querySelectorAll('.btn-ses-refresh').forEach((b) => { b.onclick = () => api.refreshAllTabs(b.dataset.sid); });
    el.querySelectorAll('.btn-stop-ses').forEach((b) => { b.onclick = () => api.stopSession(b.dataset.sid); });
    el.querySelectorAll('.btn-del-ses').forEach((b) => { b.onclick = () => api.deleteSession(b.dataset.sid); });

    // Update persistent Live Screen Viewer header without resetting the image/input unnecessarily
    if (curTab) {
      viewerCard.classList.remove('hidden');
      const tabIdx = Math.max(0, tabs.findIndex((x) => x.id === curTab.id)) + 1;
      $('live-viewer-title').textContent = `Tab ${tabIdx} · ${curTab.viewportLabel || curTab.category} · Identity: ${curTab.deviceName || 'Preparing'}`;
      $('live-viewer-subtitle').textContent = `${formatTabProxyLabel(curTab)} · Exit IP: ${curTab.exitIp} (${curTab.country || '-'}) · ${curTab.timezone || '-'} · ${curTab.locale || '-'}`;
      $('live-step-banner').textContent = `▶ ${curTab.status}: ${curTab.stepLabel || 'Running'}`;

      document.querySelectorAll('.btn-vp-mode').forEach((btn) => {
        btn.classList.toggle('active', String(curTab.category || '').toUpperCase() === btn.dataset.vpmode);
      });

      const urlInp = $('live-tab-url-input');
      if (document.activeElement !== urlInp && curTab.currentUrl && curTab.currentUrl !== lastPreviewUrlSync) {
        urlInp.value = curTab.currentUrl;
        lastPreviewUrlSync = curTab.currentUrl;
      }
      const isClosedOrDone = curSes.status !== 'RUNNING' || String(curTab.status).includes('Wiped') || String(curTab.status).includes('Closed') || String(curTab.status).includes('Rotated');
      if (isClosedOrDone) {
        $('live-tab-screen-img').classList.add('hidden');
        $('live-tab-placeholder').classList.remove('hidden');
        $('live-tab-placeholder').textContent = `${curTab.title}: ${curTab.status} (${curTab.stepLabel}). Click another running tab above or "+ Add Tab".`;
      }
    } else {
      viewerCard.classList.add('hidden');
    }

    const logLines = curSes.logs || [];
    if (logLines.length) {
      logsWrap.classList.remove('hidden');
      $('tech-logs-count').textContent = String(logLines.length);
      $('tech-logs-box').textContent = logLines.join('\n');
    } else {
      logsWrap.classList.add('hidden');
    }
  }

  async function requestLiveFrameNow() {
    if (previewFetchBusy || activeNavTab !== 'sessions' || !activeSessionId || !activeTabId) return;
    const sessions = (appData && appData.runtime && appData.runtime.sessions) || [];
    const curSes = sessions.find((s) => s.id === activeSessionId);
    if (!curSes || curSes.status !== 'RUNNING') return;
    previewFetchBusy = true;
    try {
      const res = await api.captureTabFrame({ sessionId: activeSessionId, tabId: activeTabId });
      if (res && res.ok && res.dataUrl && res.tabId === activeTabId) {
        const img = $('live-tab-screen-img');
        img.src = res.dataUrl;
        img.classList.remove('hidden');
        $('live-tab-placeholder').classList.add('hidden');
        const urlInp = $('live-tab-url-input');
        if (document.activeElement !== urlInp && res.url && res.url !== lastPreviewUrlSync) {
          urlInp.value = res.url;
          lastPreviewUrlSync = res.url;
        }
      }
    } catch {
      // keep previous frame cleanly while loading
    } finally {
      previewFetchBusy = false;
    }
  }

  function startLiveScreenLoop() {
    stopLiveScreenLoop();
    previewPollingTimer = setInterval(() => {
      if (activeNavTab === 'sessions') {
        const sessions = (appData && appData.runtime && appData.runtime.sessions) || [];
        const curSes = sessions.find((s) => s.id === activeSessionId);
        const rtEl = $('live-ses-runtime');
        if (rtEl && curSes && curSes.status === 'RUNNING') {
          rtEl.textContent = formatRuntimeMmSs(curSes.startedAtMs);
        }
        requestLiveFrameNow();
      }
    }, 600);
  }

  function stopLiveScreenLoop() {
    if (previewPollingTimer) clearInterval(previewPollingTimer);
    previewPollingTimer = null;
  }

  function formatRepeatSummary(sch) {
    if (sch.repeatMode === 'INTERVAL_MINUTES') return `Every ${sch.intervalMinutes || 60}m`;
    if (sch.repeatMode === 'ONCE' && !sch.repeatMask) return 'Once';
    const mask = Number(sch.repeatMask || 0);
    if (!mask) return 'Daily';
    return REPEAT_DAYS.filter(([, b]) => (mask & b) !== 0).map(([l]) => l).join(', ');
  }

  function renderSchedulesScreen() {
    const schedules = appData.state.schedules || [];
    const el = $('schedules-container');
    if (!schedules.length) {
      el.innerHTML = '<div class="card muted">No schedules yet. Click "+ Add Schedule" above to create one cleanly.</div>';
      return;
    }
    el.innerHTML = schedules.map((sch) => {
      const sp = sch.spec || {};
      const linksCount = (sp.linkEntries && sp.linkEntries.length) || 1;
      const timingTxt = sch.isAutoTimeEnabled
        ? `Window ${sch.earliestStart || '09:00'}–${sch.latestStart || '18:00'} (${sch.gapMin || 15}–${sch.gapMax || 45}m)`
        : sch.timeHhMm;
      const orgBadge = sp.organic && sp.organic.enabled ? `<span class="badge green">Organic ${escapeHtml(sp.organic.sourceMode || 'MIX')}</span>` : '';
      return `
        <div class="card">
          <div class="card-head-row">
            <div>
              <h3>${escapeHtml(sch.name)} <span class="badge ${sch.enabled ? 'green' : 'amber'}">${sch.enabled ? 'Enabled' : 'Paused'}</span> ${orgBadge}</h3>
              <div class="muted">${escapeHtml(timingTxt)} · ${escapeHtml(formatRepeatSummary(sch))} · ${linksCount} link(s) · ${escapeHtml(sp.mode || 'WORKFLOW')} · ${sp.tabs || sp.tabCount || 2} tabs</div>
              <div class="muted">${escapeHtml(sp.urlsText || '')}</div>
            </div>
            <div class="row-gap">
              <button class="btn-gradient sm btn-run-sch" data-id="${escapeHtml(sch.id)}">Run Now</button>
              <button class="btn-soft sm btn-edit-sch" data-id="${escapeHtml(sch.id)}">Edit</button>
              <button class="btn-soft sm btn-toggle-sch" data-id="${escapeHtml(sch.id)}">${sch.enabled ? 'Pause' : 'Enable'}</button>
              <button class="btn-danger sm btn-del-sch" data-id="${escapeHtml(sch.id)}">Delete</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    el.querySelectorAll('.btn-run-sch').forEach((b) => {
      b.onclick = async () => {
        try {
          await api.runScheduleNow(b.dataset.id);
          switchTab('sessions');
          showToast('Scheduled session launched!');
        } catch (e) { showToast(e.message); }
      };
    });
    el.querySelectorAll('.btn-edit-sch').forEach((b) => {
      b.onclick = () => {
        const sch = appData.state.schedules.find((x) => x.id === b.dataset.id);
        if (sch) openScheduleEditor(sch);
      };
    });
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

  function renderOrganicAnalytics() {
    if (!appData) return;
    const logs = appData.state.organicVisitLogs || [];
    const total = logs.length;
    const bySource = { SEARCH: 0, SOCIAL: 0, DIRECT: 0 };
    const byEng = {};
    const hourly = new Array(24).fill(0);
    let fallbacks = 0;
    let bouncedCnt = 0;

    for (const l of logs) {
      bySource[l.source] = (bySource[l.source] || 0) + 1;
      const engKey = l.engineOrPlatform || 'Direct';
      byEng[engKey] = (byEng[engKey] || 0) + 1;
      if (l.fallbackReason) fallbacks += 1;
      if (l.bounced) bouncedCnt += 1;
      const h = ((Number(l.hourOfDay || 0) % 24) + 24) % 24;
      hourly[h] += 1;
    }
    const bouncePct = total ? Math.round((bouncedCnt * 100) / total) : 0;

    $('organic-analytics-summary').textContent = `${total} visit(s) · Bounce ${bouncePct}% · Fallbacks ${fallbacks}`;
    $('org-stat-search').textContent = String(bySource.SEARCH || 0);
    $('org-stat-social').textContent = String(bySource.SOCIAL || 0);
    $('org-stat-direct').textContent = String(bySource.DIRECT || 0);
    $('org-stat-bounce').textContent = `${bouncePct}%`;

    $('organic-engines-badges').innerHTML = Object.entries(byEng)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([k, v]) => `<span class="badge">${escapeHtml(k)}: ${v}</span>`)
      .join('');

    $('organic-logs-list').innerHTML = logs.length
      ? logs.slice(0, 40).map((l) => `
        <div class="step-row" style="flex-direction:column;align-items:stretch;">
          <div class="card-head-row">
            <strong>${escapeHtml(l.source)} · ${escapeHtml(l.engineOrPlatform)} (${escapeHtml(l.variant)})</strong>
            <span class="muted">${new Date(l.createdAtMs).toLocaleString()}</span>
          </div>
          <div class="muted">Persona: ${escapeHtml(l.personaId)} · Shim: ${l.shimUsed ? 'ON' : 'OFF'} · Bounce: ${l.bounced} · Referer: ${escapeHtml(l.refererUrl || '(Direct — none)')}</div>
        </div>
      `).join('')
      : 'No organic visits recorded yet. Enable Organic Traffic Source on New Automation.';

    // Draw 24h Traffic Curve Canvas
    const canvas = $('organic-curve-canvas');
    if (canvas && canvas.getContext) {
      const ctx = canvas.getContext('2d');
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      const maxV = Math.max(1, ...hourly);
      const stepW = w / 24;
      const barW = Math.max(6, stepW * 0.56);

      ctx.fillStyle = 'rgba(217, 54, 144, 0.72)';
      for (let i = 0; i < 24; i++) {
        const barH = hourly[i] > 0 ? Math.max(5, (h - 22) * (hourly[i] / maxV)) : 0;
        if (barH > 0) {
          ctx.fillRect(i * stepW + (stepW - barW) / 2, h - 14 - barH, barW, barH);
        }
      }

      const curveWeights = appData.organicCurveWeights || [];
      if (curveWeights.length === 24) {
        ctx.beginPath();
        ctx.strokeStyle = '#7b4bff';
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 24; i++) {
          const x = i * stepW + stepW / 2;
          const y = (h - 16) * (1 - curveWeights[i]) + 4;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.fillStyle = '#635d78';
      ctx.font = '10px sans-serif';
      [0, 6, 12, 18, 23].forEach((hr) => {
        ctx.fillText(`${String(hr).padStart(2, '0')}h`, hr * stepW + 4, h - 2);
      });
    }
  }

  function renderReportsAndSettings() {
    const s = appData.state.settings || {};
    const stats = s.stats || {};
    const lastRunStr = stats.lastRunAtMs ? new Date(stats.lastRunAtMs).toLocaleString() : 'Never';
    $('prof-version').textContent = `v${appData.version || '1.0.0'}`;
    $('prof-sessions').textContent = String(stats.sessions || 0);
    $('prof-tabs').textContent = String(stats.tabsOpened || 0);
    $('prof-last-run').textContent = lastRunStr;
    $('profile-summary-line').textContent = `Orbital PC v${appData.version || '1.0.0'} (Code ${appData.versionCode || 1}) · Last Run: ${lastRunStr}`;

    $('set-theme').value = s.theme || 'dark';
    $('set-browser-pref').value = s.browserPreference || 'AUTO';
    $('set-max-concurrent').value = String(s.maxConcurrentLiveTabs || 6);
    $('set-ram-threshold').value = String(s.ramThresholdPct || 85);
    $('set-proxy-name-hide').checked = s.proxyNameHide !== false;
    $('set-start-windows').checked = Boolean(s.startWithWindows);
    $('cooldown-count').textContent = String(Object.keys(appData.state.usedIpCooldowns || {}).length);

    const reps = appData.state.runReports || [];
    $('reports-list').innerHTML = reps.length
      ? reps.slice(0, 60).map((r) => `
        <div class="step-row" style="flex-direction:column;align-items:stretch;">
          <div class="card-head-row">
            <strong>${escapeHtml(r.sessionName)} · ${escapeHtml(r.modeOrPreset)}</strong>
            <span class="muted">${r.createdAtMs ? new Date(r.createdAtMs).toLocaleString() : '-'}</span>
          </div>
          <div class="muted">${escapeHtml(r.targetUrl)} · Tabs: ${r.tabsOpened} · Cycles: ${r.cycles || 1} · ${r.durationSec}s · ${escapeHtml(r.stopReason)}</div>
        </div>
      `).join('')
      : 'No completed runs recorded yet.';

    renderOrganicAnalytics();
  }

  function renderPrivacyDiagnosticsScreen() {
    const el = $('privacy-diag-container');
    if (!el || !appData) return;
    const liveSessions = ((appData.runtime && appData.runtime.sessions) || []).filter((s) => s.status === 'RUNNING');
    const liveTabs = [];
    for (const s of liveSessions) {
      for (const t of (s.tabs || [])) {
        if (!String(t.status).includes('Wiped') && !String(t.status).includes('Closed')) {
          liveTabs.push({ ses: s, tab: t });
        }
      }
    }
    if (!liveTabs.length) {
      el.innerHTML = `
        <div class="env-cell">
          <div class="card-head-row"><strong>Live Exit IP / WebRTC / Timezone / Leak Checks</strong><span class="badge amber">PENDING</span></div>
          <div class="muted small-mt">No active tab is currently running. Launch a session tab and click "Run Live Tab Checks" to inspect real live metrics (no fake PASS).</div>
        </div>
      `;
      return;
    }

    el.innerHTML = liveTabs.map(({ ses, tab }) => {
      const inspected = Array.isArray(lastPrivacyResults) ? lastPrivacyResults.find((x) => x.tabId === tab.id) : null;
      const checksHtml = inspected && Array.isArray(inspected.scorecard)
        ? `<div class="env-grid small-mt">${inspected.scorecard.map((c) => {
            const cls = c.status === 'PASS' ? 'green' : (c.status === 'FAIL' ? 'red' : 'amber');
            return `<div class="env-cell"><div class="card-head-row"><strong>${escapeHtml(c.title)}</strong><span class="badge ${cls}">${escapeHtml(c.status)}</span></div><div class="muted">${escapeHtml(c.detail)}</div></div>`;
          }).join('')}</div>`
        : `<div class="env-grid small-mt">
            <div class="env-cell"><div class="card-head-row"><strong>Exit IP</strong><span class="badge ${tab.exitIp && !tab.exitIp.includes('Verify') && !tab.exitIp.includes('Blocked') ? 'green' : (tab.verifyError ? 'red' : 'amber')}">${tab.exitIp && !tab.exitIp.includes('Verify') ? escapeHtml(tab.exitIp) : 'PENDING'}</span></div><div class="muted">${escapeHtml(tab.country || '-')} · ${escapeHtml(formatTabProxyLabel(tab))}</div><div class="muted">${escapeHtml(tab.verifyPath || 'Pending')} (${escapeHtml(tab.verifyEndpoint || 'none')})</div></div>
            <div class="env-cell"><div class="card-head-row"><strong>Verify Details</strong><span class="badge ${tab.verifyError ? 'red' : 'green'}">${tab.verifyError ? 'ERROR' : 'OK'}</span></div><div class="muted">${escapeHtml(tab.verifyError || (tab.lastVerifyAtMs ? `Checked ${new Date(tab.lastVerifyAtMs).toLocaleTimeString()}` : 'Not verified yet'))}</div></div>
            <div class="env-cell"><div class="card-head-row"><strong>Timezone / Locale</strong><span class="badge ${tab.timezone ? 'green' : 'amber'}">${tab.timezone ? 'SET' : 'PENDING'}</span></div><div class="muted">${escapeHtml(tab.timezone || '-')} · ${escapeHtml(tab.locale || '-')}</div></div>
            <div class="env-cell"><div class="card-head-row"><strong>Live Leak Audit</strong><span class="badge amber">PENDING</span></div><div class="muted">Click "Run Live Tab Checks" above to probe WebRTC/DNS/Navigator/Battery.</div></div>
          </div>`;
      return `
        <div class="card" style="margin-bottom:0;">
          <div class="card-head-row">
            <strong>${escapeHtml(ses.name)} · ${escapeHtml(tab.title)}</strong>
            <span class="badge">${escapeHtml(tab.status)}</span>
          </div>
          ${checksHtml}
        </div>
      `;
    }).join('');
  }

  function renderDeviceIsolationScreen() {
    if (!appData) return;
    const presets = appData.devicePresets || [];
    const liveWrap = $('dev-live-assignments');
    const liveSessions = ((appData.runtime && appData.runtime.sessions) || []).filter((s) => s.status === 'RUNNING');
    const activeRows = [];
    for (const s of liveSessions) {
      for (const t of (s.tabs || [])) {
        if (!String(t.status).includes('Wiped') && !String(t.status).includes('Closed')) {
          activeRows.push(`<div class="step-row"><span><strong>${escapeHtml(s.name)} · ${escapeHtml(t.title)}</strong></span><span>${escapeHtml(t.deviceName || 'Selecting...')} (${escapeHtml(t.viewportLabel || t.category)})</span></div>`);
        }
      }
    }
    liveWrap.innerHTML = activeRows.length ? activeRows.join('') : 'No running tabs right now.';

    const filtered = devFilterCategory === 'ALL'
      ? presets
      : presets.filter((p) => p.category === devFilterCategory);
    $('dev-presets-count').textContent = String(filtered.length);
    $('dev-presets-grid').innerHTML = filtered.map((p) => `
      <div class="tab-mini-card">
        <div class="card-head-row">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="badge">${escapeHtml(p.category)}</span>
        </div>
        <div class="muted">${p.width}×${p.height} · DPR ${p.dpr || 2} · ${escapeHtml(p.platform || '')}</div>
        <div class="muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.webglRenderer || '')}</div>
      </div>
    `).join('');
  }

  async function copyTextWithFeedback(text, successMsg = 'Logs copied to clipboard!') {
    const val = String(text || '').trim();
    if (!val) return showToast('Nothing to copy yet');
    try { await api.copyText(val); } catch {}
    try { if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(val); } catch {}
    showToast(successMsg);
  }

  function formatCombinedErrorReport(res) {
    if (!res) return '';
    const sections = [];
    sections.push(`Orbital PC v${res.version || '1.0.0'} · ${res.platform || 'Windows'} · ${new Date().toISOString()}`);
    if (res.sessionErrors && res.sessionErrors.length) {
      sections.push(`\n--- Session / Proxy / Tab Errors (${res.sessionErrors.length}) ---\n` + res.sessionErrors.join('\n'));
    }
    if (res.runtimeErrorLines && res.runtimeErrorLines.length) {
      sections.push(`\n--- Runtime Error Lines (${res.runtimeErrorLines.length}) ---\n` + res.runtimeErrorLines.join('\n'));
    }
    if (res.crashText && res.crashText.trim()) {
      sections.push(`\n--- Persistent Error & Crash Log (${res.filePath || 'local'}) ---\n` + res.crashText.trim());
    }
    if (sections.length === 1) {
      sections.push('\nNo errors or crashes recorded yet.');
    }
    return sections.join('\n');
  }

  async function refreshLogsTab() {
    const box = $('logs-combined-box');
    if (!box) return;
    const res = await api.getErrorLogs();
    const formatted = formatCombinedErrorReport(res);
    box.textContent = formatted;
    const count = (res.sessionErrors ? res.sessionErrors.length : 0) + (res.crashText ? res.crashText.split('=== ').length - 1 : 0);
    if ($('logs-error-count')) $('logs-error-count').textContent = `${count} error entry(s)`;
    if ($('logs-tab-meta') && res.filePath) $('logs-tab-meta').textContent = `Local Log File: ${res.filePath}`;
  }

  async function refreshStorageManager() {
    const listEl = $('storage-categories-list');
    if (!listEl) return;
    const sum = await api.getStorageSummary();
    const cats = [
      { key: 'settings', label: 'Settings & Organic Config', desc: `${sum.settings.bytes} bytes` },
      { key: 'proxies', label: 'Proxies & 24h Cooldowns', desc: `${sum.proxies.count} profile(s) · ${sum.proxies.bytes} bytes` },
      { key: 'schedules', label: 'Saved Schedules', desc: `${sum.schedules.count} schedule(s) · ${sum.schedules.bytes} bytes` },
      { key: 'sessions', label: 'Live / Recent Sessions', desc: `${sum.sessions.count} session(s) · ${sum.sessions.bytes} bytes` },
      { key: 'reports', label: 'Run Reports & Organic Logs', desc: `${sum.reports.count} entry(s) · ${sum.reports.bytes} bytes` },
    ];
    listEl.innerHTML = cats.map((c) => `
      <div class="step-row">
        <div>
          <strong>${escapeHtml(c.label)}</strong>
          <div class="muted">${escapeHtml(c.desc)}</div>
        </div>
        <button class="btn-danger sm btn-clear-cat" data-cat="${escapeHtml(c.key)}" data-lbl="${escapeHtml(c.label)}">Clear</button>
      </div>
    `).join('');

    listEl.querySelectorAll('.btn-clear-cat').forEach((btn) => {
      btn.onclick = async () => {
        const cat = btn.dataset.cat;
        const lbl = btn.dataset.lbl;
        if (!window.confirm(`Clear ONLY "${lbl}"? Other stored categories (like proxies/schedules) will stay untouched.`)) return;
        await api.clearStorageCategory(cat);
        showToast(`Cleared ${lbl}`);
        refreshStorageManager();
      };
    });
  }

  function renderStepsModal() {
    const listEl = $('steps-editor-list');
    listEl.innerHTML = editingSteps.map((st, idx) => `
      <div class="step-row">
        <span style="flex:1"><strong>${idx + 1}.</strong> ${escapeHtml(st.label)}</span>
        <label class="tick-chip" style="padding:3px 8px;font-size:11px;"><input type="checkbox" class="st-skip" data-idx="${idx}" ${st.skippable ? 'checked' : ''} /> 15% Skip</label>
        <button class="btn-soft sm st-up" data-idx="${idx}">↑</button>
        <button class="btn-soft sm st-dn" data-idx="${idx}">↓</button>
        <button class="btn-danger sm st-rm" data-idx="${idx}">Remove</button>
      </div>
    `).join('');

    listEl.querySelectorAll('.st-skip').forEach((c) => {
      c.onchange = () => { editingSteps[Number(c.dataset.idx)].skippable = c.checked; };
    });
    listEl.querySelectorAll('.st-up').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.dataset.idx);
        if (i > 0) {
          [editingSteps[i - 1], editingSteps[i]] = [editingSteps[i], editingSteps[i - 1]];
          renderStepsModal();
        }
      };
    });
    listEl.querySelectorAll('.st-dn').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.dataset.idx);
        if (i < editingSteps.length - 1) {
          [editingSteps[i + 1], editingSteps[i]] = [editingSteps[i], editingSteps[i + 1]];
          renderStepsModal();
        }
      };
    });
    listEl.querySelectorAll('.st-rm').forEach((b) => {
      b.onclick = () => {
        editingSteps.splice(Number(b.dataset.idx), 1);
        renderStepsModal();
      };
    });
  }

  // ==================== EVENT BINDINGS ====================
  document.querySelectorAll('.nav-item').forEach((btn) => { btn.onclick = () => switchTab(btn.dataset.tab); });
  document.querySelectorAll('[data-close-modal]').forEach((btn) => { btn.onclick = () => closeModal(btn.dataset.closeModal); });

  $('btn-home-new-auto').onclick = () => switchTab('automation');
  $('btn-cta-launch').onclick = () => switchTab('automation');
  $('btn-home-new-schedule').onclick = () => openScheduleEditor(null, null);

  $('btn-join-telegram').onclick = () => api.openExternal(getCommunityUrls().telegramUrl);
  $('btn-join-youtube').onclick = () => api.openExternal(getCommunityUrls().youtubeUrl);
  $('btn-join-whatsapp').onclick = () => showToast('WhatsApp Community coming soon!');

  $('btn-welcome-continue').onclick = async () => {
    await api.updateSettings({ hasCompletedWelcome: true });
    $('welcome-overlay').classList.add('hidden');
  };
  $('btn-admin-gate-retry').onclick = async () => {
    await api.refreshAdminConfig();
    const full = await api.getAll();
    appData = full;
    renderAll();
    showToast('Checked remote panel status');
  };
  $('btn-vpn-try-connect').onclick = () => showToast('VPN Engine is PENDING — fail-closed to protect your IP.');
  $('btn-vpn-use-proxy').onclick = () => switchTab('proxies');
  $('btn-refresh-storage').onclick = () => refreshStorageManager();
  $('btn-run-all-diagnostics').onclick = async () => {
    showToast('Inspecting live running tabs...');
    lastPrivacyResults = await api.runAllTabsPrivacyCheck();
    renderPrivacyDiagnosticsScreen();
    showToast(lastPrivacyResults.length ? `Audited ${lastPrivacyResults.length} active tab(s)` : 'No active tabs running (PENDING)');
  };
  document.querySelectorAll('.btn-dev-filter').forEach((btn) => {
    btn.onclick = () => {
      devFilterCategory = btn.dataset.devcat;
      document.querySelectorAll('.btn-dev-filter').forEach((b) => b.classList.toggle('active', b === btn));
      renderDeviceIsolationScreen();
    };
  });
  $('btn-check-admin-now').onclick = async () => {
    const res = await api.refreshAdminConfig();
    const full = await api.getAll();
    appData = full;
    renderAll();
    showToast(res.lastError ? `Panel check fail-open: ${res.lastError}` : 'Panel status synced');
  };
  $('btn-view-crash-log').onclick = async () => {
    const res = await api.getErrorLogs();
    $('crash-log-content').textContent = formatCombinedErrorReport(res);
    if (res && res.filePath) $('crash-log-path').textContent = res.filePath;
    openModal('modal-crash-log');
  };
  $('btn-copy-crash-log').onclick = () => copyTextWithFeedback($('crash-log-content').textContent, 'Error logs copied! Paste & send to support.');
  $('btn-clear-crash-log').onclick = async () => {
    await api.clearCrashLog();
    $('crash-log-content').textContent = 'Logs cleared.';
    if ($('logs-combined-box')) $('logs-combined-box').textContent = 'Logs cleared.';
    showToast('Error logs cleared');
  };
  $('btn-refresh-logs').onclick = () => refreshLogsTab();
  $('btn-copy-all-logs').onclick = async () => {
    const res = await api.getErrorLogs();
    await copyTextWithFeedback(formatCombinedErrorReport(res), 'Error logs copied! Paste & send.');
  };
  $('btn-save-logs-file').onclick = async () => {
    const res = await api.getErrorLogs();
    const txt = formatCombinedErrorReport(res);
    const saved = await api.saveTextFile({ defaultName: 'orbital-pc-error-logs.txt', content: txt });
    if (!saved.canceled) showToast('Error logs saved to .txt file');
  };
  $('btn-clear-logs-tab').onclick = async () => {
    await api.clearCrashLog();
    await refreshLogsTab();
    showToast('Logs cleared');
  };
  $('px-name-hide-toggle').onchange = async () => {
    await api.updateSettings({ proxyNameHide: $('px-name-hide-toggle').checked });
    showToast($('px-name-hide-toggle').checked ? 'Proxy Name-Hide enabled' : 'Proxy host/IP visible');
  };

  // Multi-links + Bulk Links
  $('btn-auto-add-link').onclick = () => {
    linkRows.push({ url: '', workflowKey: null });
    renderLinkRows('auto-links-list', linkRows, 'auto-links-count');
  };
  $('btn-sch-add-link').onclick = () => {
    schLinkRows.push({ url: '', workflowKey: null });
    renderLinkRows('sch-links-list', schLinkRows, 'sch-links-count');
  };
  function openBulkLinksModal(target) {
    bulkLinksTarget = target;
    $('bulk-links-wf').innerHTML = buildWorkflowOptionsHtml(null);
    $('bulk-links-text').value = '';
    openModal('modal-bulk-links');
  }
  $('btn-auto-bulk-links').onclick = () => openBulkLinksModal('AUTO');
  $('btn-sch-bulk-links').onclick = () => openBulkLinksModal('SCHEDULE');
  $('btn-pick-links-txt').onclick = async () => {
    const res = await api.pickTextFile({ title: 'Select Links (.txt)', extensions: ['txt', 'csv'] });
    if (!res.canceled && res.content) $('bulk-links-text').value = res.content;
  };
  $('btn-apply-bulk-links').onclick = () => {
    const tokens = String($('bulk-links-text').value || '').split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
    const wf = $('bulk-links-wf').value || null;
    const mode = $('bulk-links-mode').value;
    const valid = [];
    for (const t of tokens) {
      const u = t.includes('://') ? t : `https://${t}`;
      try { new URL(u); valid.push({ url: u, workflowKey: wf }); } catch {}
    }
    if (!valid.length) return showToast('No valid links found');
    const targetArr = bulkLinksTarget === 'SCHEDULE' ? schLinkRows : linkRows;
    const base = mode === 'REPLACE' ? [] : targetArr.filter((r) => String(r.url || '').trim());
    const merged = [...base, ...valid];
    if (bulkLinksTarget === 'SCHEDULE') {
      schLinkRows = merged;
      renderLinkRows('sch-links-list', schLinkRows, 'sch-links-count');
    } else {
      linkRows = merged;
      renderLinkRows('auto-links-list', linkRows, 'auto-links-count');
    }
    closeModal('modal-bulk-links');
    showToast(`Imported ${valid.length} link(s)`);
  };

  // Workflows & Steps
  $('btn-new-custom-wf').onclick = () => {
    $('new-wf-name').value = `My Workflow ${(appData.state.customWorkflows || []).length + 1}`;
    openModal('modal-new-workflow');
  };
  $('btn-confirm-new-wf').onclick = async () => {
    const name = $('new-wf-name').value.trim();
    if (!name) return showToast('Enter a workflow name');
    const saved = await api.saveCustomWorkflow({ name, steps: editingSteps });
    selectedCustomWorkflowId = saved.id;
    closeModal('modal-new-workflow');
    syncSelectedPresetSteps();
    renderStepsModal();
    openModal('modal-steps');
    showToast(`Created "${saved.name}" — customize steps now!`);
  };
  $('btn-customize-steps').onclick = () => { renderStepsModal(); openModal('modal-steps'); };
  $('btn-add-step-item').onclick = () => {
    const lbl = String($('new-step-label').value || '').trim();
    if (!lbl) return;
    editingSteps.push({ id: editingSteps.length + 1, label: lbl, optional: false, skippable: $('new-step-skip').checked });
    $('new-step-label').value = '';
    $('new-step-skip').checked = false;
    renderStepsModal();
  };
  $('btn-save-steps-modal').onclick = async () => {
    if (selectedCustomWorkflowId) {
      const cw = (appData.state.customWorkflows || []).find((x) => x.id === selectedCustomWorkflowId);
      if (cw) await api.saveCustomWorkflow({ ...cw, steps: editingSteps });
    }
    $('steps-count').textContent = String(editingSteps.length);
    closeModal('modal-steps');
    showToast('Workflow steps updated');
  };
  $('btn-save-as-workflow-modal').onclick = async () => {
    const name = `My Workflow ${(appData.state.customWorkflows || []).length + 1}`;
    const saved = await api.saveCustomWorkflow({ name, steps: editingSteps });
    selectedCustomWorkflowId = saved.id;
    closeModal('modal-steps');
    showToast(`Saved as "${saved.name}"`);
  };

  // Auto Mode & Run Window UI
  $('auto-loop-mode').onchange = () => {
    const on = $('auto-loop-mode').checked;
    $('auto-tabs-slider-box').classList.toggle('hidden', on);
    $('auto-mode-details').classList.toggle('hidden', !on);
  };
  $('auto-run-window').onchange = () => {
    const v = $('auto-run-window').value;
    $('auto-duration-wrap').classList.toggle('hidden', v !== 'DURATION');
    $('auto-timewindow-wrap').classList.toggle('hidden', v !== 'TIME_WINDOW');
  };

  // Organic Switch & Settings Modal
  $('org-enabled').onchange = async () => {
    await api.updateOrganicConfig({ enabled: $('org-enabled').checked });
  };
  $('btn-open-organic-settings').onclick = () => openOrganicSettingsModal('GLOBAL');
  $('btn-sch-open-organic-settings').onclick = () => openOrganicSettingsModal('SCHEDULE', schOrganicDraft);

  ['hp', 'speed', 'ret', 'int', 'bounce'].forEach((k) => {
    const sl = $(`org-sl-${k}`);
    sl.oninput = () => {
      $(`lbl-org-${k}`).textContent = k === 'speed' ? `${Number(sl.value).toFixed(2)}x` : `${sl.value}%`;
    };
  });
  $('btn-org-add-kw').onclick = () => {
    const val = $('org-new-kw').value.trim();
    if (!val) return;
    if (!organicDraft.keywords.includes(val)) organicDraft.keywords.push(val);
    $('org-new-kw').value = '';
    syncOrganicModalUi();
  };
  $('btn-org-import-kw-file').onclick = async () => {
    const res = await api.pickTextFile({ title: 'Import Keywords (.txt)', extensions: ['txt', 'csv'] });
    if (res.canceled || !res.content) return;
    const items = res.content.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
    organicDraft.keywords = Array.from(new Set([...(organicDraft.keywords || []), ...items]));
    syncOrganicModalUi();
    showToast(`Added ${items.length} keyword(s) from file`);
  };
  $('btn-org-add-own-url').onclick = () => {
    const val = $('org-new-own-url').value.trim();
    if (!/^https?:\/\//i.test(val)) return showToast('Enter valid http:// or https:// social URL');
    if (!organicDraft.ownSocialUrls.includes(val)) organicDraft.ownSocialUrls.push(val);
    $('org-new-own-url').value = '';
    syncOrganicModalUi();
  };
  $('btn-org-import-social-file').onclick = async () => {
    const res = await api.pickTextFile({ title: 'Import Social URLs (.txt)', extensions: ['txt', 'csv'] });
    if (res.canceled || !res.content) return;
    const items = res.content.split(/[\r\n,]+/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
    organicDraft.ownSocialUrls = Array.from(new Set([...(organicDraft.ownSocialUrls || []), ...items]));
    syncOrganicModalUi();
    showToast(`Imported ${items.length} social URL(s)`);
  };
  $('btn-org-export-json').onclick = async () => {
    const cfg = readOrganicDraftInputs();
    const res = await api.saveTextFile({ defaultName: 'orbital-organic-preset.json', content: JSON.stringify(cfg, null, 2) });
    if (!res.canceled) showToast('Organic preset saved to file');
  };
  $('btn-org-import-json').onclick = async () => {
    const res = await api.pickTextFile({ title: 'Load Organic Preset (.json)', extensions: ['json'] });
    if (res.canceled || !res.content) return;
    try {
      const parsed = JSON.parse(res.content);
      organicDraft = { ...organicDraft, ...parsed };
      syncOrganicModalUi();
      showToast('Loaded Organic preset file');
    } catch { showToast('Invalid JSON preset file'); }
  };
  $('btn-save-organic-settings').onclick = async () => {
    const cfg = readOrganicDraftInputs();
    if (organicTarget === 'SCHEDULE') {
      schOrganicDraft = cfg;
      $('sch-org-enabled').checked = Boolean(cfg.enabled);
      $('sch-org-mode').value = cfg.sourceMode || 'MIX';
      closeModal('modal-organic-settings');
      showToast('Schedule Organic settings updated');
    } else {
      await api.updateOrganicConfig(cfg);
      closeModal('modal-organic-settings');
      showToast('Organic settings saved');
    }
  };

  // Routing & Proxy Screen
  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.onclick = () => {
      routingMode = b.dataset.routing;
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      $('routing-pool-controls').classList.toggle('hidden', routingMode !== 'AUTO');
      $('routing-vpn-pending-banner').classList.toggle('hidden', routingMode !== 'VPN');
      if (routingMode === 'AUTO') {
        renderFreeCountryChips('routing-free-countries-wrap', selectedFreeCountries, $('pool-free').checked);
      }
    };
  });
  $('pool-free').onchange = () => {
    renderFreeCountryChips('routing-free-countries-wrap', selectedFreeCountries, routingMode === 'AUTO' && $('pool-free').checked);
  };
  $('sch-pool-free').onchange = () => {
    renderFreeCountryChips('sch-free-countries-wrap', schSelectedFreeCountries, $('sch-routing-mode').value !== 'DIRECT' && $('sch-pool-free').checked);
  };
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
  $('btn-clear-single-proxy').onclick = () => { selectedSingleProxyId = null; renderAll(); };
  let editingProxyId = null;

  function resetAddProxyModal(existing = null) {
    editingProxyId = existing ? existing.id : null;
    $('px-modal-title').textContent = existing ? 'Edit Proxy Profile' : 'Add Proxy (Smart Auto-Detect)';
    $('px-quick-paste').value = '';
    $('px-name').value = existing ? (existing.profileName || '') : '';
    $('px-section').value = existing ? (existing.section || 'MY_ROTATING') : 'MY_ROTATING';
    $('px-protocol').value = existing ? (existing.protocol || 'HTTP') : 'AUTO';
    $('px-host').value = existing ? (existing.host || '') : '';
    $('px-port').value = existing ? String(existing.port || '') : '';
    $('px-user').value = existing ? (existing.username || '') : '';
    $('px-pass').value = existing ? (existing.password || '') : '';
    $('px-session-template').value = existing ? (existing.sessionUsernameTemplate || '') : '';
    $('px-sticky-minutes').value = existing ? String(existing.stickyDurationMinutes || 60) : '60';
    $('px-extra-auth').value = existing ? (existing.extraAuthParams || '') : '';
    $('px-country').value = existing ? (existing.country || '') : '';
    $('px-folder').value = existing ? (existing.folderName || 'Other IP') : 'Other IP';
    $('px-test-status-box').classList.add('hidden');
    $('px-test-status-box').textContent = '';
    $('btn-force-save-proxy').classList.toggle('hidden', !existing);
    $('btn-save-proxy').textContent = existing ? 'Test & Update' : 'Test & Add Proxy';
  }

  function openAddProxyModal(existing = null) {
    resetAddProxyModal(existing);
    openModal('modal-add-proxy');
  }

  $('btn-open-add-proxy').onclick = () => openAddProxyModal(null);
  $('btn-auto-open-add-proxy').onclick = () => openAddProxyModal(null);
  $('btn-sch-open-add-proxy').onclick = () => openAddProxyModal(null);
  $('btn-open-bulk-proxy').onclick = () => openModal('modal-bulk-proxy');
  $('btn-auto-open-bulk-proxy').onclick = () => openModal('modal-bulk-proxy');
  $('btn-sch-open-bulk-proxy').onclick = () => openModal('modal-bulk-proxy');

  function parseClientQuickProxy(raw) {
    const line = String(raw || '').trim();
    if (!line) return null;
    let working = line;
    let explicitProto = null;
    const m = working.match(/^(https?|socks5h?|socks4a?):\/\/(.+)$/i);
    if (m) {
      const p = m[1].toUpperCase();
      explicitProto = p === 'SOCKS5H' ? 'SOCKS5' : ((p === 'SOCKS4A' || p === 'SOCKS4') ? 'SOCKS4' : p);
      working = m[2].trim().split('/')[0];
    }
    let host = '';
    let port = '';
    let user = '';
    let pass = '';
    if (working.includes('|') && !working.includes('@')) {
      const p = working.split('|').map((x) => x.trim()).filter(Boolean);
      if (p.length === 2 || p.length >= 4) {
        host = p[0]; port = p[1];
        if (p.length >= 4) { user = p[2]; pass = p.slice(3).join(':'); }
      } else if (p.length === 3 && p[0].includes(':')) {
        const hp = p[0].split(':');
        if (hp.length === 2) { host = hp[0]; port = hp[1]; user = p[1]; pass = p[2]; }
      }
    } else if (working.includes('@')) {
      const idx = working.lastIndexOf('@');
      const cred = working.slice(0, idx);
      const addr = working.slice(idx + 1);
      const pIdx = addr.lastIndexOf(':');
      if (pIdx > 0) {
        host = addr.slice(0, pIdx);
        port = addr.slice(pIdx + 1);
        const cIdx = cred.indexOf(':');
        if (cIdx >= 0) { user = cred.slice(0, cIdx); pass = cred.slice(cIdx + 1); }
        else { user = cred; }
      }
    } else {
      const parts = working.split(':');
      if (parts.length === 2) { host = parts[0]; port = parts[1]; }
      else if (parts.length >= 4) { host = parts[0]; port = parts[1]; user = parts[2]; pass = parts.slice(3).join(':'); }
    }
    const pNum = Number(port);
    if (!host || !Number.isInteger(pNum) || pNum < 1 || pNum > 65535) return null;
    return { host: host.trim(), port: pNum, username: user.trim(), password: pass, explicitProto };
  }

  $('px-quick-paste').oninput = () => {
    const parsed = parseClientQuickProxy($('px-quick-paste').value);
    if (!parsed) return;
    $('px-host').value = parsed.host;
    $('px-port').value = String(parsed.port);
    $('px-user').value = parsed.username;
    $('px-pass').value = parsed.password;
    if (parsed.explicitProto) $('px-protocol').value = parsed.explicitProto;
    if (!$('px-name').value.trim()) $('px-name').value = `${parsed.host}:${parsed.port}`;
  };

  $('btn-px-tpl-fusion').onclick = () => {
    $('px-session-template').value = '{username}-sessid-{sessionId}-sessTime-3600s';
    $('px-section').value = 'MY_ROTATING';
  };
  $('btn-px-tpl-country').onclick = () => {
    $('px-session-template').value = '{username}-country-{country}-sessid-{sessionId}-sessTime-3600s';
    $('px-section').value = 'MY_ROTATING';
  };
  $('btn-px-tpl-clear').onclick = () => {
    $('px-session-template').value = '';
  };

  async function submitSmartAddProxy(skipTest) {
    const btn = $('btn-save-proxy');
    const forceBtn = $('btn-force-save-proxy');
    const box = $('px-test-status-box');
    btn.disabled = true;
    forceBtn.disabled = true;
    btn.textContent = skipTest ? 'Saving...' : 'Testing Protocol & Country...';
    box.classList.remove('hidden');
    box.textContent = skipTest ? 'Saving proxy...' : 'Checking proxy tunnel (HTTP / HTTPS / SOCKS5) & detecting Country...';
    try {
      const res = await api.smartTestAndAddProxy({
        editId: editingProxyId,
        rawInput: $('px-quick-paste').value.trim(),
        profileName: $('px-name').value.trim(),
        section: $('px-section').value,
        protocol: $('px-protocol').value,
        host: $('px-host').value.trim(),
        port: Number($('px-port').value),
        username: $('px-user').value.trim(),
        password: $('px-pass').value,
        sessionUsernameTemplate: $('px-session-template').value.trim(),
        stickyDurationMinutes: Math.max(1, Math.min(1440, Number($('px-sticky-minutes').value || 60) || 60)),
        extraAuthParams: $('px-extra-auth').value.trim(),
        country: $('px-country').value.trim().toUpperCase(),
        folderName: $('px-folder').value.trim() || 'Other IP',
        skipTest,
      });
      if (res && res.ok) {
        const p = res.proxy || {};
        const wasEdit = Boolean(editingProxyId);
        editingProxyId = null;
        closeModal('modal-add-proxy');
        showToast(skipTest
          ? `${wasEdit ? 'Updated' : 'Saved'} ${p.profileName} (${p.protocol})`
          : `${wasEdit ? 'Updated' : 'Added'} & Working: ${p.country || 'IP'} · ${p.protocol} · ${p.lastExitIp || ''}`);
      } else {
        box.textContent = `❌ Proxy test fail: ${(res && res.error) || 'Connection failed'}. Aap details check karke dubara try karein ya "Save Anyway" dabayein.`;
        forceBtn.classList.remove('hidden');
      }
    } catch (e) {
      box.textContent = `❌ Error: ${e && e.message ? e.message : e}`;
      forceBtn.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      forceBtn.disabled = false;
      btn.textContent = editingProxyId ? 'Test & Update' : 'Test & Add Proxy';
    }
  }

  $('btn-save-proxy').onclick = () => submitSmartAddProxy(false);
  $('btn-force-save-proxy').onclick = () => submitSmartAddProxy(true);

  $('btn-pick-txt').onclick = async () => {
    const res = await api.pickProxyTxtFile();
    if (!res.canceled && res.content) $('bulk-text').value = res.content;
  };
  $('btn-run-bulk-import').onclick = async () => {
    const raw = $('bulk-text').value;
    if (!raw.trim()) return showToast('Paste proxies or load a .txt file first');
    const btn = $('btn-run-bulk-import');
    const autoTest = $('bulk-test-after-add').checked;
    btn.disabled = true;
    btn.textContent = 'Importing...';
    try {
      const res = await api.bulkImport({
        rawText: raw,
        testAfterAdd: autoTest,
        destination: {
          section: $('bulk-dest').value,
          protocol: $('bulk-proto').value,
          folderName: $('bulk-folder').value.trim() || 'Other IP',
        },
      });
      closeModal('modal-bulk-proxy');
      showToast(res.backgroundTesting
        ? `Imported ${res.addedCount} proxies — testing Protocol & Country fast in background...`
        : `Imported ${res.addedCount} proxies (${res.skippedDuplicates} duplicates skipped)`);
    } catch (e) {
      showToast(`Import error: ${e && e.message ? e.message : e}`);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Import All';
    }
  };
  $('btn-test-section-proxies').onclick = async () => {
    const list = getFilteredProxiesForView().slice(0, 200).map((p) => p.id);
    if (!list.length) return showToast('No proxies in current tab to test');
    showToast(`Testing ${list.length} proxies...`);
    const res = await api.bulkTestProxies({ proxyIds: list });
    showToast(`Test complete: ${res.reachable}/${res.tested} reachable`);
  };
  $('btn-export-working-proxies').onclick = async () => {
    const working = (appData.state.proxies || []).filter((p) => p.lastTestStatus === 'REACHABLE' || p.section === 'MY_ROTATING' || p.section === 'MY_FIXED');
    const lines = working.map((p) => `${p.protocol.toLowerCase()}://${p.username ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password)}@` : ''}${p.host}:${p.port}`).join('\n');
    const res = await api.saveTextFile({ defaultName: 'orbital-working-proxies.txt', content: lines });
    if (!res.canceled) showToast(`Exported ${working.length} proxies`);
  };

  async function runFreeSync() {
    showToast('Syncing server free proxies...');
    try {
      const res = await api.syncServerFreeProxies();
      showToast(`Synced ${res.count} working free proxies`);
    } catch (e) { showToast(`Sync failed: ${e.message}`); }
  }
  $('btn-sync-free-proxies').onclick = runFreeSync;
  $('btn-sync-free-home').onclick = runFreeSync;

  $('btn-install-chromium').onclick = async () => {
    const logBox = $('browser-install-log');
    logBox.textContent = 'Verifying / Installing Playwright Chromium...\n';
    logBox.classList.remove('hidden');
    const res = await api.installChromium();
    showToast(res.ok ? 'Chromium installed cleanly!' : 'Chromium download failed — see log');
  };

  // Start Automation & Save Schedule
  async function triggerStartAutomation() {
    try {
      const spec = buildCurrentAutomationSpec();
      await api.updateOrganicConfig(spec.organic);
      await api.startSession(spec);
      switchTab('sessions');
      showToast('Automation started!');
    } catch (e) { showToast(e.message || 'Failed to start automation'); }
  }
  $('btn-start-automation').onclick = triggerStartAutomation;
  $('btn-start-automation-bottom').onclick = triggerStartAutomation;
  $('btn-auto-to-schedule').onclick = () => openScheduleEditor(null, buildCurrentAutomationSpec());
  $('btn-save-schedule-from-auto').onclick = () => openScheduleEditor(null, buildCurrentAutomationSpec());
  $('btn-open-add-schedule').onclick = () => openScheduleEditor(null, null);

  ['sch-timing-mode', 'sch-mode', 'sch-device-mix', 'sch-auto-mode', 'sch-run-window', 'sch-routing-mode'].forEach((id) => {
    $(id).onchange = syncScheduleModalVisibility;
  });
  $('auto-device-mix').onchange = () => {
    const isManual = $('auto-device-mix').value === 'MANUAL';
    $('auto-manual-device-wrap').classList.toggle('hidden', !isManual);
    if (isManual) populateManualPresetSelect('auto-manual-preset');
  };

  $('btn-save-schedule-modal').onclick = async () => {
    const cleanLinks = schLinkRows.map((r) => ({ url: String(r.url || '').trim(), workflowKey: r.workflowKey || null })).filter((r) => r.url);
    if (!cleanLinks.length) return showToast('Add at least one target link to save schedule');

    const tm = $('sch-timing-mode').value;
    const h = Math.max(0, Math.min(23, Number($('sch-hour').value || 9)));
    const m = Math.max(0, Math.min(59, Number($('sch-minute').value || 0)));
    const hhmm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const repeatMode = tm === 'INTERVAL'
      ? 'INTERVAL_MINUTES'
      : (schIsOnce ? 'ONCE' : (schRepeatMask > 0 ? 'DAYS_MASK' : 'DAILY'));

    const allowedOtherFolders = Array.from(document.querySelectorAll('.sch-other-tick:checked')).map((c) => c.value);
    const organicSpec = { ...(schOrganicDraft || appData.state.organicConfig || {}), enabled: $('sch-org-enabled').checked, sourceMode: $('sch-org-mode').value };

    await api.saveSchedule({
      id: editingScheduleId || undefined,
      name: $('sch-name').value.trim() || 'Scheduled Run',
      enabled: $('sch-enabled').checked,
      isAutoTimeEnabled: tm === 'AUTO_WINDOW',
      timeHhMm: hhmm,
      earliestStart: $('sch-earliest').value.trim() || '09:00',
      latestStart: $('sch-latest').value.trim() || '18:00',
      gapMin: Number($('sch-gap-min').value || 15),
      gapMax: Number($('sch-gap-max').value || 45),
      repeatMask: schRepeatMask,
      repeatMode,
      intervalMinutes: Number($('sch-interval-mins').value || 60),
      spec: {
        linkEntries: cleanLinks,
        urlsText: cleanLinks.map((x) => x.url).join('\n'),
        mode: $('sch-mode').value,
        workflowPresetId: $('sch-preset').value || 'ADS_WALA',
        customJs: $('sch-custom-js').value,
        deviceMix: $('sch-device-mix').value,
        manualPresetId: $('sch-manual-preset').value || '',
        manualWidth: Number($('sch-manual-width').value || 412),
        manualHeight: Number($('sch-manual-height').value || 892),
        tabCount: Number($('sch-tabs').value || 3),
        autoMode: $('sch-auto-mode').checked,
        tabMin: Number($('sch-tab-min').value || 2),
        tabMax: Number($('sch-tab-max').value || 6),
        gapMinMin: Number($('sch-gap-mode-min').value || 2),
        gapMaxMin: Number($('sch-gap-mode-max').value || 6),
        autoCycles: Number($('sch-cycles').value || 3),
        runWindowMode: $('sch-run-window').value,
        durationMinutes: Number($('sch-duration-mins').value || 60),
        windowStartTime: $('sch-win-start').value.trim() || '10:00',
        windowEndTime: $('sch-win-end').value.trim() || '14:00',
        autoRestartCycle: $('sch-restart-cycle').checked,
        visibleBrowser: $('sch-visible-browser').checked,
        refreshMinSec: Number($('sch-ref-min').value || 25),
        refreshMaxSec: Number($('sch-ref-max').value || 60),
        scrollMinSec: Number($('sch-scr-min').value || 4),
        scrollMaxSec: Number($('sch-scr-max').value || 10),
        smartAutoClick: $('sch-smart-click').checked,
        humanTiming: $('sch-human-timing').checked,
        randomizedWaits: $('sch-rand-waits').checked,
        lowMemoryPause: $('sch-low-mem').checked,
        organic: organicSpec,
        routing: {
          mode: $('sch-routing-mode').value,
          allowMyRotating: $('sch-pool-rot').checked,
          allowMyFixed: $('sch-pool-fix').checked,
          allowFree: $('sch-pool-free').checked,
          allowedFreeCountries: Array.from(schSelectedFreeCountries),
          allowedOtherFolders,
        },
      },
    });
    closeModal('modal-schedule-editor');
    showToast(editingScheduleId ? 'Schedule updated!' : 'Schedule created!');
  };

  // Profile / Organic Analytics / Settings / Backups
  $('btn-clear-organic-logs').onclick = async () => {
    await api.clearOrganicLogs();
    showToast('Organic visit logs cleared');
  };
  $('btn-export-organic-csv').onclick = async () => {
    const logs = (appData.state.organicVisitLogs || []);
    const rows = ['timestamp,source,engineOrPlatform,variant,shimUsed,bounced,personaId,refererUrl,targetUrl']
      .concat(logs.map((l) => [
        new Date(l.createdAtMs).toISOString(), l.source, l.engineOrPlatform, l.variant,
        l.shimUsed, l.bounced, l.personaId, JSON.stringify(l.refererUrl || ''), JSON.stringify(l.targetUrl || ''),
      ].join(',')));
    const res = await api.saveTextFile({ defaultName: 'orbital-organic-logs.csv', content: rows.join('\n') });
    if (!res.canceled) showToast('Organic logs CSV exported');
  };
  $('btn-export-history-csv').onclick = async () => {
    const reps = (appData.state.runReports || []);
    const rows = ['sessionName,modeOrPreset,targetUrl,tabsOpened,scrolls,clicks,errors,durationSec,stopReason']
      .concat(reps.map((r) => [
        JSON.stringify(r.sessionName || ''), JSON.stringify(r.modeOrPreset || ''), JSON.stringify(r.targetUrl || ''),
        r.tabsOpened, r.scrolls, r.clicks, r.errors, r.durationSec, JSON.stringify(r.stopReason || ''),
      ].join(',')));
    const res = await api.saveTextFile({ defaultName: 'orbital-run-history.csv', content: rows.join('\n') });
    if (!res.canceled) showToast('Run history CSV exported');
  };
  $('btn-export-workspace').onclick = async () => {
    const json = await api.exportWorkspace();
    const res = await api.saveTextFile({ defaultName: 'orbital-pc-backup.json', content: json });
    if (!res.canceled) showToast('Workspace backup saved');
  };
  $('btn-import-workspace').onclick = async () => {
    const picked = await api.pickTextFile({ title: 'Restore Orbital Backup (.json)', extensions: ['json'] });
    if (picked.canceled || !picked.content) return;
    try {
      const sum = await api.importWorkspace(picked.content);
      showToast(`Restored: ${sum.proxies} proxies, ${sum.schedules} schedules, ${sum.workflows} workflows`);
    } catch (e) { showToast(`Restore failed: ${e.message}`); }
  };

  $('btn-save-settings').onclick = async () => {
    await api.updateSettings({
      theme: $('set-theme').value,
      browserPreference: $('set-browser-pref').value,
      maxConcurrentLiveTabs: Math.max(1, Math.min(12, Number($('set-max-concurrent').value || 6))),
      ramThresholdPct: Math.max(55, Math.min(95, Number($('set-ram-threshold').value || 85))),
      proxyNameHide: $('set-proxy-name-hide').checked,
      startWithWindows: $('set-start-windows').checked,
    });
    showToast('Settings saved');
  };
  $('set-theme').onchange = async () => {
    await api.updateSettings({ theme: $('set-theme').value });
  };
  $('btn-clear-cooldowns').onclick = async () => {
    await api.clearCooldowns();
    showToast('24h IP cooldowns cleared');
  };

  // Live Embedded Tab Toolbar & Interactive Viewport Handlers
  async function runLiveViewerAction(action, payload = {}) {
    if (!activeSessionId || !activeTabId) return showToast('Select a running tab card first');
    const res = await api.tabAction({ sessionId: activeSessionId, tabId: activeTabId, action, payload });
    if (action === 'inspect' && res && res.diag) {
      const d = res.diag;
      const vBadge = $('env-check-verdict');
      if (vBadge) {
        const v = res.verdict || 'PARTIAL';
        vBadge.textContent = v === 'ALL_PASS' ? '10/10 PASS' : (v === 'LEAK_FOUND' ? 'LEAK FOUND' : 'PARTIAL (DIRECT)');
        vBadge.className = `badge ${v === 'ALL_PASS' ? 'green' : (v === 'LEAK_FOUND' ? 'red' : 'amber')}`;
      }
      if (Array.isArray(res.scorecard) && res.scorecard.length) {
        $('env-check-grid').innerHTML = res.scorecard.map((c) => {
          const cls = c.status === 'PASS' ? 'green' : (c.status === 'FAIL' ? 'red' : 'amber');
          return `<div class="env-cell"><div class="card-head-row"><strong style="color:var(--primary);">${escapeHtml(c.title)}</strong><span class="badge ${cls}">${escapeHtml(c.status)}</span></div><div class="muted">${escapeHtml(c.detail)}</div></div>`;
        }).join('') + `<div class="env-cell" style="grid-column:1 / -1;"><strong style="color:var(--primary);">Live JS Audit · User-Agent</strong><div class="muted">${escapeHtml(d.userAgent || '-')}</div></div>`;
      } else {
        const items = [
          ['Exit IP', `${d.exitIp || '-'} (${d.country || '-'})`],
          ['Device Preset', d.deviceName || '-'],
          ['Intl TimeZone / Offset', `${d.timezone || '-'} (${d.offsetMinutes ?? '?'} min)`],
          ['navigator.webdriver', String(d.webdriver)],
          ['Platform / Screen', `${d.platform || '-'} · ${d.screen || '-'} (DPR ${d.dpr || '?'})`],
          ['CPU / Memory / Touch', `${d.hardwareConcurrency || '-'} cores · ${d.deviceMemory || '-'} GB · Touch ${d.maxTouchPoints ?? '?'}`],
          ['WebGL', `${d.webglVendor || '-'} / ${d.webglRenderer || '-'}`],
          ['Notifications / Cookies', `${d.notificationPermission || 'default'} · ${d.cookieCount ?? 0} cookie(s)`],
          ['Languages', Array.isArray(d.languages) ? d.languages.join(', ') : String(d.languages || '-')],
          ['User-Agent', d.userAgent || '-'],
        ];
        $('env-check-grid').innerHTML = items.map(([k, v]) => `
          <div class="env-cell"><strong style="color:var(--primary);">${escapeHtml(k)}</strong><div>${escapeHtml(v)}</div></div>
        `).join('');
      }
      openModal('modal-env-check');
    } else if (res && !res.ok && res.error) {
      showToast(res.error);
    } else {
      setTimeout(requestLiveFrameNow, 250);
    }
  }

  $('btn-live-back').onclick = () => runLiveViewerAction('back');
  $('btn-live-fwd').onclick = () => runLiveViewerAction('forward');
  $('btn-live-reload').onclick = () => runLiveViewerAction('reload');
  $('btn-live-popout').onclick = () => runLiveViewerAction('front');
  $('btn-live-inspect').onclick = () => runLiveViewerAction('inspect');
  $('btn-live-close').onclick = () => runLiveViewerAction('close');
  document.querySelectorAll('.btn-vp-mode').forEach((btn) => {
    btn.onclick = () => {
      const m = btn.dataset.vpmode;
      const customWrap = $('live-vp-custom-wrap');
      if (customWrap) customWrap.classList.toggle('hidden', m !== 'CUSTOM');
      if (m !== 'CUSTOM') {
        runLiveViewerAction('resizeProfile', { mode: m });
      } else {
        document.querySelectorAll('.btn-vp-mode').forEach((x) => x.classList.toggle('active', x === btn));
      }
    };
  });
  $('btn-vp-apply-custom').onclick = () => {
    const w = Number($('live-vp-custom-w').value || 412);
    const h = Number($('live-vp-custom-h').value || 892);
    runLiveViewerAction('resizeProfile', { mode: 'CUSTOM', width: w, height: h });
  };
  $('btn-live-go').onclick = () => runLiveViewerAction('goto', { url: $('live-tab-url-input').value });
  $('live-tab-url-input').onkeydown = (e) => {
    if (e.key === 'Enter') runLiveViewerAction('goto', { url: $('live-tab-url-input').value });
  };
  $('live-tab-screen-img').onclick = (e) => {
    const rect = e.target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xFrac = (e.clientX - rect.left) / rect.width;
    const yFrac = (e.clientY - rect.top) / rect.height;
    runLiveViewerAction('clickAt', { xFrac, yFrac });
  };
  $('live-viewport-stage').addEventListener('wheel', (e) => {
    if (!activeSessionId || !activeTabId) return;
    e.preventDefault();
    runLiveViewerAction('wheel', { deltaY: e.deltaY });
  }, { passive: false });

  // Real-time listeners & Bootstrap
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

  initDottedSlider('auto-tabs');
  initDottedSlider('sch-tabs');

  api.getAll().then((initial) => {
    appData = initial;
    renderLinkRows('auto-links-list', linkRows, 'auto-links-count');
    syncSelectedPresetSteps();
    renderAll();
  });
})();
