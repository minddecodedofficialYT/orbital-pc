'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, Notification, clipboard } = require('electron');
const { OrbitalStore, parseFlexibleProxyInput } = require('./storage');
const { WORKFLOW_PRESETS, DEVICE_PRESETS } = require('../shared/presets');
const { detectAvailableBrowser, installPlaywrightChromium } = require('./browserFinder');
const { testProxyProfile, fetchServerFreeProxies } = require('./proxyEngine');
const { DAY_NIGHT_HOURLY_WEIGHTS } = require('./organicEngine');
const { AutomationRunner } = require('./automationRunner');
const { fetchPcAdminConfig, evaluateAdminGate, CURRENT_PC_VERSION_CODE } = require('./adminPanel');
const { CrashLogger } = require('./crashLogger');

let mainWindow = null;
let store = null;
let runner = null;
let tray = null;
let crashLogger = null;
let adminPollTimer = null;
let adminConfig = null;
let adminGate = { mode: 'ALLOW', shouldStopBackground: false, title: '', message: '', downloadUrl: '' };
let adminLastError = '';
let isQuitting = false;

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('orbital:stateUpdated', getFullPayload());
}

function getFullPayload() {
  const browser = detectAvailableBrowser(
    store.state.settings.browserPreference,
    store.state.settings.customBrowserPath,
  );
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const ramUsedPct = totalMemMb ? Math.round(((totalMemMb - freeMemMb) / totalMemMb) * 100) : 0;
  return {
    version: app.getVersion(),
    versionCode: CURRENT_PC_VERSION_CODE,
    state: store.state,
    runtime: runner.getPublicSnapshot(),
    browser,
    admin: {
      config: adminConfig,
      gate: adminGate,
      lastError: adminLastError,
    },
    workflowPresets: WORKFLOW_PRESETS,
    devicePresetsCount: DEVICE_PRESETS.length,
    devicePresets: DEVICE_PRESETS.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      width: p.screenWidth,
      height: p.screenHeight,
      platform: p.platform,
      webglRenderer: p.webglRenderer,
      dpr: p.dpr,
    })),
    organicCurveWeights: DAY_NIGHT_HOURLY_WEIGHTS,
    systemInfo: { totalMemMb, freeMemMb, ramUsedPct, cpus: os.cpus().length },
  };
}

async function pollAdminControlOnce() {
  try {
    const res = await fetchPcAdminConfig();
    if (res.ok && res.config) {
      adminConfig = res.config;
      adminLastError = '';
      adminGate = evaluateAdminGate(adminConfig, CURRENT_PC_VERSION_CODE);
      if (adminGate.shouldStopBackground || adminGate.mode === 'FORCE_UPDATE') {
        runner?.setRemotePaused(true);
        if (adminGate.shouldStopBackground) {
          await runner?.stopAllSessions(`Remote control: ${adminGate.title || adminGate.mode}`);
        }
      } else {
        runner?.setRemotePaused(false);
      }
      broadcastState();
    } else if (res.error) {
      adminLastError = res.error;
    }
  } catch (err) {
    adminLastError = err.message || 'Admin poll error';
  }
}

function showDesktopNotification(title, body) {
  try {
    if (Notification && Notification.isSupported()) {
      new Notification({
        title: String(title || 'Orbital PC Studio'),
        body: String(body || ''),
      }).show();
    }
  } catch {}
}

function createSystemTray() {
  if (tray) return;
  try {
    const iconPath = path.join(__dirname, '../../build/icon.png');
    const img = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    tray = new Tray(img);
    tray.setToolTip('Orbital PC Studio');
    const menu = Menu.buildFromTemplate([
      {
        label: 'Open Orbital PC Studio',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow();
          }
        },
      },
      { label: 'Background Scheduler Active', enabled: false },
      { type: 'separator' },
      {
        label: 'Quit Orbital PC',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
    tray.on('double-click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch {}
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 840,
    minWidth: 980,
    minHeight: 680,
    title: 'Orbital PC Studio',
    icon: path.join(__dirname, '../../build/icon.png'),
    backgroundColor: '#FCE8F3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.setMenuBarVisibility(false);
}

app.on('before-quit', () => {
  isQuitting = true;
  if (adminPollTimer) clearInterval(adminPollTimer);
  runner?.stopSchedulerLoop();
});

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'orbital-data');
  crashLogger = new CrashLogger(dataDir);
  crashLogger.installProcessHandlers();
  store = new OrbitalStore(dataDir);
  runner = new AutomationRunner(store, () => broadcastState(), {
    onError: (src, err) => crashLogger?.recordError('RUNTIME ERROR', src, err),
    onScheduledRunFinished: ({ sessionName, status, statusMessage }) => {
      const ok = status === 'COMPLETED';
      showDesktopNotification(
        ok ? `Scheduled Run Finished: ${sessionName}` : `Scheduled Run Failed: ${sessionName}`,
        statusMessage || status,
      );
    },
  });
  runner.startSchedulerLoop();
  createSystemTray();
  pollAdminControlOnce();
  adminPollTimer = setInterval(pollAdminControlOnce, 10 * 60 * 1000);

  try {
    if (process.platform === 'win32' && store.state.settings.startWithWindows !== undefined) {
      app.setLoginItemSettings({ openAtLogin: Boolean(store.state.settings.startWithWindows) });
    }
  } catch {}

  ipcMain.handle('orbital:getAll', () => getFullPayload());

  ipcMain.handle('orbital:startSession', async (_, spec) => {
    const id = await runner.startSession(spec);
    broadcastState();
    return { ok: true, sessionId: id };
  });

  ipcMain.handle('orbital:stopSession', async (_, sessionId) => {
    await runner.stopSession(sessionId);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:deleteSession', async (_, sessionId) => {
    await runner.deleteSession(sessionId);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:addProxy', (_, input) => {
    const p = store.addOrUpdateProxy(input);
    broadcastState();
    return p;
  });

  ipcMain.handle('orbital:smartTestAndAddProxy', async (_, payload = {}) => {
    const rawProto = String(payload.protocol || 'AUTO').toUpperCase();
    let parsed = null;
    if (payload.rawInput && String(payload.rawInput).trim()) {
      parsed = parseFlexibleProxyInput(payload.rawInput, rawProto);
      if (!parsed && (!payload.host || !payload.port)) {
        return {
          ok: false,
          error: 'Proxy format samajh nahi aaya. Sahi examples: 1.2.3.4:8080, ip:port:user:pass, user:pass@ip:port, socks5://...',
        };
      }
    }
    const host = String((parsed && parsed.host) || payload.host || '').trim();
    const port = Number((parsed && parsed.port) || payload.port || 0);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'Valid Proxy Host aur Port (1-65535) zaroori hai.' };
    }
    const username = String((parsed && parsed.username !== undefined ? parsed.username : payload.username) || '').trim();
    const password = String((parsed && parsed.password !== undefined ? parsed.password : payload.password) || '');
    const explicitProto = parsed && parsed.explicitProtocol ? parsed.protocol : rawProto;
    const isAuto = explicitProto === 'AUTO' || Boolean(parsed && parsed.autoDetectProtocol);

    const candidate = {
      ...(payload.editId ? { id: String(payload.editId) } : {}),
      profileName: String(payload.profileName || '').trim() || `${host}:${port}`,
      section: payload.section || 'MY_ROTATING',
      folderName: String(payload.folderName || 'Other IP').trim() || 'Other IP',
      protocol: isAuto ? 'AUTO' : explicitProto,
      autoDetectProtocol: isAuto,
      host,
      port,
      username,
      password,
      sessionUsernameTemplate: String(payload.sessionUsernameTemplate || '').trim(),
      stickyDurationMinutes: Math.max(1, Math.min(1440, Number(payload.stickyDurationMinutes || 60) || 60)),
      extraAuthParams: String(payload.extraAuthParams || '').trim(),
      country: String(payload.country || '').trim().toUpperCase(),
    };

    if (payload.skipTest) {
      const saved = store.addOrUpdateProxy({
        ...candidate,
        protocol: isAuto ? 'HTTP' : candidate.protocol,
        lastTestStatus: 'UNTESTED',
      });
      broadcastState();
      return { ok: true, proxy: saved, testResult: null };
    }

    const res = await testProxyProfile(candidate);
    if (res.status === 'REACHABLE') {
      const saved = store.addOrUpdateProxy({
        ...candidate,
        protocol: res.detectedProtocol || (isAuto ? 'HTTP' : candidate.protocol),
        autoDetectProtocol: false,
        country: candidate.country || res.country || '',
        city: res.city || '',
        lastExitIp: res.exitIp || '',
        lastLatencyMs: res.latencyMs,
        lastTestStatus: 'REACHABLE',
        lastTestedAtMs: Date.now(),
      });
      broadcastState();
      return { ok: true, proxy: saved, testResult: res };
    }

    if (runner) {
      runner.recordErrorLog(`SmartAddProxy (${candidate.profileName})`, `${res.status}: ${res.friendlyError || res.message}`);
    }
    return {
      ok: false,
      error: res.friendlyError || `${res.status}: ${res.message}`,
      testResult: res,
      candidate,
    };
  });

  ipcMain.handle('orbital:bulkImport', async (_, { rawText, destination, testAfterAdd = true }) => {
    const res = store.bulkImportProxies(rawText, destination);
    broadcastState();
    const shouldBackgroundTest = Boolean(testAfterAdd && Array.isArray(res.addedIds) && res.addedIds.length);
    if (shouldBackgroundTest) {
      const addedSet = new Set(res.addedIds);
      const targets = store.state.proxies.filter((p) => addedSet.has(p.id));
      // Run fast live testing in background chunks of 6 so UI never blocks/spins indefinitely
      setImmediate(async () => {
        try {
          const chunkSize = 6;
          for (let i = 0; i < targets.length; i += chunkSize) {
            const batch = targets.slice(i, i + chunkSize);
            await Promise.all(batch.map(async (proxy) => {
              const tRes = await testProxyProfile(proxy).catch((e) => ({
                status: 'PROTOCOL_ERROR',
                latencyMs: null,
                exitIp: '',
                country: '',
                city: '',
                message: e && e.message ? e.message : 'Test error',
              }));
              if (tRes.status !== 'REACHABLE' && runner) {
                runner.recordErrorLog(`BulkProxyTest (${proxy.profileName})`, `${tRes.status}: ${tRes.friendlyError || tRes.message}`);
              }
              store.addOrUpdateProxy({
                ...proxy,
                protocol: tRes.detectedProtocol || proxy.protocol,
                autoDetectProtocol: false,
                country: proxy.country || tRes.country || '',
                city: proxy.city || tRes.city || '',
                lastTestStatus: tRes.status,
                lastLatencyMs: tRes.latencyMs,
                lastExitIp: tRes.exitIp || proxy.lastExitIp,
                lastTestedAtMs: Date.now(),
              });
            }));
            broadcastState();
          }
        } catch {}
      });
    }
    return { ...res, backgroundTesting: shouldBackgroundTest };
  });

  ipcMain.handle('orbital:pickProxyTxtFile', async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Text File (.txt / .csv)',
      properties: ['openFile'],
      filters: [{ name: 'Text / Data Files', extensions: ['txt', 'csv', 'json'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true, content: '' };
    return { canceled: false, content: fs.readFileSync(picked.filePaths[0], 'utf8'), filePath: picked.filePaths[0] };
  });

  ipcMain.handle('orbital:pickTextFile', async (_, { title = 'Select File', extensions = ['txt', 'csv', 'json'] } = {}) => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title,
      properties: ['openFile'],
      filters: [{ name: 'Supported Files', extensions }],
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true, content: '' };
    return { canceled: false, content: fs.readFileSync(picked.filePaths[0], 'utf8'), filePath: picked.filePaths[0] };
  });

  ipcMain.handle('orbital:saveTextFile', async (_, { defaultName = 'orbital-export.txt', content = '' } = {}) => {
    const saved = await dialog.showSaveDialog(mainWindow, {
      title: 'Save File',
      defaultPath: defaultName,
    });
    if (saved.canceled || !saved.filePath) return { canceled: true };
    fs.writeFileSync(saved.filePath, String(content || ''), 'utf8');
    return { canceled: false, filePath: saved.filePath };
  });

  ipcMain.handle('orbital:deleteProxy', (_, proxyId) => {
    store.deleteProxy(proxyId);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:testProxy', async (_, proxyId) => {
    const proxy = store.state.proxies.find((p) => p.id === proxyId);
    if (!proxy) return { status: 'NOT_FOUND', message: 'Proxy not found' };
    const result = await testProxyProfile(proxy);
    store.addOrUpdateProxy({
      ...proxy,
      protocol: result.detectedProtocol || proxy.protocol,
      autoDetectProtocol: false,
      country: proxy.country || result.country || '',
      city: proxy.city || result.city || '',
      lastTestStatus: result.status,
      lastLatencyMs: result.latencyMs,
      lastExitIp: result.exitIp || proxy.lastExitIp,
      lastTestedAtMs: Date.now(),
    });
    if (result.status !== 'REACHABLE' && runner) {
      runner.recordErrorLog(`ProxyTest (${proxy.profileName})`, `${result.status}: ${result.message}`);
    }
    broadcastState();
    return result;
  });

  ipcMain.handle('orbital:syncServerFreeProxies', async () => {
    const list = await fetchServerFreeProxies();
    const count = store.replaceServerFreeProxies(list);
    broadcastState();
    return { ok: true, count };
  });

  ipcMain.handle('orbital:saveSchedule', (_, sch) => {
    const saved = store.saveSchedule(sch);
    broadcastState();
    return saved;
  });

  ipcMain.handle('orbital:deleteSchedule', (_, id) => {
    store.deleteSchedule(id);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:saveCustomWorkflow', (_, wf) => {
    const saved = store.saveCustomWorkflow(wf);
    broadcastState();
    return saved;
  });

  ipcMain.handle('orbital:deleteCustomWorkflow', (_, id) => {
    store.deleteCustomWorkflow(id);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:clearOrganicLogs', () => {
    store.clearOrganicVisitLogs();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:runScheduleNow', async (_, scheduleId) => {
    const sch = (store.state.schedules || []).find((x) => x.id === scheduleId);
    if (!sch) throw new Error('Schedule not found');
    sch.lastRunAtMs = Date.now();
    store.save();
    const id = await runner.startSession({ ...(sch.spec || {}), sessionName: `${sch.name} (Manual Run)` });
    broadcastState();
    return { ok: true, sessionId: id };
  });

  ipcMain.handle('orbital:addLiveTab', async (_, sessionId) => {
    const res = await runner.addLiveTab(sessionId);
    broadcastState();
    return res;
  });

  ipcMain.handle('orbital:refreshAllTabs', async (_, sessionId) => runner.refreshAllTabs(sessionId));
  ipcMain.handle('orbital:rotateAllTabs', async (_, sessionId) => runner.rotateAllTabs(sessionId));
  ipcMain.handle('orbital:verifyAllSessionIps', async (_, sessionId) => runner.verifyAllSessionIps(sessionId));
  ipcMain.handle('orbital:tabAction', async (_, { sessionId, tabId, action, payload }) => runner.tabAction(sessionId, tabId, action, payload));
  ipcMain.handle('orbital:captureTabFrame', async (_, { sessionId, tabId }) => runner.captureTabFrame(sessionId, tabId));

  ipcMain.handle('orbital:bulkTestProxies', async (_, { proxyIds = [] } = {}) => {
    const targets = store.state.proxies.filter((p) => !proxyIds.length || proxyIds.includes(p.id)).slice(0, 200);
    let reachable = 0;
    const chunkSize = 6;
    for (let i = 0; i < targets.length; i += chunkSize) {
      const batch = targets.slice(i, i + chunkSize);
      await Promise.all(batch.map(async (proxy) => {
        const result = await testProxyProfile(proxy);
        if (result.status === 'REACHABLE') reachable += 1;
        else if (runner) runner.recordErrorLog(`ProxyTest (${proxy.profileName})`, `${result.status}: ${result.message}`);
        store.addOrUpdateProxy({
          ...proxy,
          protocol: result.detectedProtocol || proxy.protocol,
          autoDetectProtocol: false,
          country: proxy.country || result.country || '',
          city: result.city || '',
          lastTestStatus: result.status,
          lastLatencyMs: result.latencyMs,
          lastExitIp: result.exitIp || proxy.lastExitIp,
          lastTestedAtMs: Date.now(),
        });
      }));
      broadcastState();
    }
    return { tested: targets.length, reachable };
  });

  ipcMain.handle('orbital:exportWorkspace', () => store.exportWorkspaceJson());
  ipcMain.handle('orbital:importWorkspace', (_, rawJson) => {
    const summary = store.importWorkspaceJson(rawJson);
    broadcastState();
    return summary;
  });

  ipcMain.handle('orbital:updateSettings', (_, patch) => {
    store.state.settings = { ...store.state.settings, ...patch };
    store.save();
    if (patch && patch.startWithWindows !== undefined) {
      try { app.setLoginItemSettings({ openAtLogin: Boolean(patch.startWithWindows) }); } catch {}
    }
    broadcastState();
    return store.state.settings;
  });

  ipcMain.handle('orbital:updateOrganicConfig', (_, patch) => {
    store.state.organicConfig = { ...store.state.organicConfig, ...patch };
    store.save();
    broadcastState();
    return store.state.organicConfig;
  });

  ipcMain.handle('orbital:clearCooldowns', () => {
    store.state.usedIpCooldowns = {};
    store.state.failedProxyRests = {};
    store.save();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('orbital:getCrashLog', () => ({
    text: crashLogger ? crashLogger.readCrashLog() : '',
    filePath: crashLogger ? crashLogger.filePath : '',
  }));

  ipcMain.handle('orbital:clearCrashLog', () => {
    const ok = crashLogger ? crashLogger.clearCrashLog() : false;
    runner?.clearRecentErrorLogs();
    return { ok };
  });

  ipcMain.handle('orbital:getErrorLogs', () => {
    const sessionErrors = runner ? runner.getRecentErrorLogs() : [];
    const crashText = crashLogger ? crashLogger.readCrashLog() : '';
    const runtimeLogs = [];
    for (const ses of (runner ? runner.getPublicSnapshot().sessions : [])) {
      for (const line of (ses.logs || [])) {
        if (/error|fail|blocked|timeout|rejected|abort|stopped/i.test(line)) {
          runtimeLogs.push(`[${ses.name}] ${line}`);
        }
      }
    }
    return {
      version: app.getVersion(),
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      filePath: crashLogger ? crashLogger.filePath : '',
      sessionErrors,
      runtimeErrorLines: runtimeLogs,
      crashText,
    };
  });

  ipcMain.handle('orbital:copyText', (_, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.handle('orbital:getStorageSummary', () => {
    return store.getStorageSizesSummary(runner.getPublicSnapshot());
  });

  ipcMain.handle('orbital:clearStorageCategory', async (_, category) => {
    if (category === 'sessions') {
      await runner.stopAllSessions('Cleared via Storage Manager');
      runner.clearAllSessions();
      broadcastState();
      return { ok: true, category };
    }
    const res = store.clearDataCategory(category);
    broadcastState();
    return res;
  });

  ipcMain.handle('orbital:refreshAdminConfig', async () => {
    await pollAdminControlOnce();
    return { config: adminConfig, gate: adminGate, lastError: adminLastError };
  });

  ipcMain.handle('orbital:runAllTabsPrivacyCheck', async () => {
    const snap = runner.getPublicSnapshot();
    const results = [];
    for (const ses of (snap.sessions || [])) {
      if (ses.status !== 'RUNNING') continue;
      for (const tab of (ses.tabs || [])) {
        if (String(tab.status).includes('Wiped') || String(tab.status).includes('Closed')) continue;
        try {
          const r = await runner.tabAction(ses.id, tab.id, 'inspect');
          if (r && r.ok) {
            results.push({
              sessionId: ses.id,
              sessionName: ses.name,
              tabId: tab.id,
              tabTitle: tab.title,
              verdict: r.verdict,
              scorecard: r.scorecard,
              diag: r.diag,
            });
          }
        } catch {}
      }
    }
    return results;
  });

  ipcMain.handle('orbital:installChromium', async () => {
    const res = await installPlaywrightChromium((line) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('orbital:browserInstallLog', line);
      }
    });
    broadcastState();
    return res;
  });

  ipcMain.handle('orbital:openExternal', (_, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
});

app.on('window-all-closed', (e) => {
  if (!isQuitting && tray) {
    e?.preventDefault?.();
    return;
  }
  runner?.stopSchedulerLoop();
  if (process.platform !== 'darwin') app.quit();
});
