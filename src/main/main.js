'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { OrbitalStore } = require('./storage');
const { WORKFLOW_PRESETS, DEVICE_PRESETS } = require('../shared/presets');
const { detectAvailableBrowser, installPlaywrightChromium } = require('./browserFinder');
const { testProxyProfile, fetchServerFreeProxies } = require('./proxyEngine');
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
  return {
    version: app.getVersion(),
    state: store.state,
    runtime: runner.getPublicSnapshot(),
    browser,
    workflowPresets: WORKFLOW_PRESETS,
    devicePresetsCount: DEVICE_PRESETS.length,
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
      title: 'Select Proxy List (.txt)',
      properties: ['openFile'],
      filters: [{ name: 'Text Files', extensions: ['txt', 'csv'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true, content: '' };
    return { canceled: false, content: fs.readFileSync(picked.filePaths[0], 'utf8') };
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
