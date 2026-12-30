'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { OrbitalStore } = require('./storage');
const { WORKFLOW_PRESETS, DEVICE_PRESETS } = require('../shared/presets');
const { detectAvailableBrowser, installPlaywrightChromium } = require('./browserFinder');
const { testProxyProfile, fetchServerFreeProxies } = require('./proxyEngine');
const { DAY_NIGHT_HOURLY_WEIGHTS } = require('./organicEngine');
const { AutomationRunner } = require('./automationRunner');

let mainWindow = null;
let store = null;
let runner = null;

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
    state: store.state,
    runtime: runner.getPublicSnapshot(),
    browser,
    workflowPresets: WORKFLOW_PRESETS,
    devicePresetsCount: DEVICE_PRESETS.length,
    devicePresets: DEVICE_PRESETS.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      width: p.screenWidth,
      height: p.screenHeight,
    })),
    organicCurveWeights: DAY_NIGHT_HOURLY_WEIGHTS,
    systemInfo: { totalMemMb, freeMemMb, ramUsedPct, cpus: os.cpus().length },
  };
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

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'orbital-data');
  store = new OrbitalStore(dataDir);
  runner = new AutomationRunner(store, () => broadcastState());
  runner.startSchedulerLoop();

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

  ipcMain.handle('orbital:bulkImport', (_, { rawText, destination }) => {
    const res = store.bulkImportProxies(rawText, destination);
    broadcastState();
    return res;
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
      lastTestStatus: result.status,
      lastLatencyMs: result.latencyMs,
      lastExitIp: result.exitIp || proxy.lastExitIp,
      lastTestedAtMs: Date.now(),
    });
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
    const targets = store.state.proxies.filter((p) => !proxyIds.length || proxyIds.includes(p.id)).slice(0, 40);
    let reachable = 0;
    const chunkSize = 5;
    for (let i = 0; i < targets.length; i += chunkSize) {
      const batch = targets.slice(i, i + chunkSize);
      await Promise.all(batch.map(async (proxy) => {
        const result = await testProxyProfile(proxy);
        if (result.status === 'REACHABLE') reachable += 1;
        store.addOrUpdateProxy({
          ...proxy,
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
  });
});

app.on('window-all-closed', () => {
  runner?.stopSchedulerLoop();
  if (process.platform !== 'darwin') app.quit();
});
