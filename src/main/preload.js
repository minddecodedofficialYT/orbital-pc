'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbitalApi', {
  getAll: () => ipcRenderer.invoke('orbital:getAll'),
  startSession: (spec) => ipcRenderer.invoke('orbital:startSession', spec),
  stopSession: (sessionId) => ipcRenderer.invoke('orbital:stopSession', sessionId),
  deleteSession: (sessionId) => ipcRenderer.invoke('orbital:deleteSession', sessionId),
  addProxy: (input) => ipcRenderer.invoke('orbital:addProxy', input),
  smartTestAndAddProxy: (payload) => ipcRenderer.invoke('orbital:smartTestAndAddProxy', payload),
  bulkImport: (payload) => ipcRenderer.invoke('orbital:bulkImport', payload),
  pickProxyTxtFile: () => ipcRenderer.invoke('orbital:pickProxyTxtFile'),
  pickTextFile: (opts) => ipcRenderer.invoke('orbital:pickTextFile', opts),
  saveTextFile: (opts) => ipcRenderer.invoke('orbital:saveTextFile', opts),
  deleteProxy: (proxyId) => ipcRenderer.invoke('orbital:deleteProxy', proxyId),
  testProxy: (proxyId) => ipcRenderer.invoke('orbital:testProxy', proxyId),
  bulkTestProxies: (opts) => ipcRenderer.invoke('orbital:bulkTestProxies', opts),
  syncServerFreeProxies: () => ipcRenderer.invoke('orbital:syncServerFreeProxies'),
  saveSchedule: (sch) => ipcRenderer.invoke('orbital:saveSchedule', sch),
  deleteSchedule: (id) => ipcRenderer.invoke('orbital:deleteSchedule', id),
  runScheduleNow: (id) => ipcRenderer.invoke('orbital:runScheduleNow', id),
  saveCustomWorkflow: (wf) => ipcRenderer.invoke('orbital:saveCustomWorkflow', wf),
  deleteCustomWorkflow: (id) => ipcRenderer.invoke('orbital:deleteCustomWorkflow', id),
  clearOrganicLogs: () => ipcRenderer.invoke('orbital:clearOrganicLogs'),
  addLiveTab: (sessionId) => ipcRenderer.invoke('orbital:addLiveTab', sessionId),
  refreshAllTabs: (sessionId) => ipcRenderer.invoke('orbital:refreshAllTabs', sessionId),
  rotateAllTabs: (sessionId) => ipcRenderer.invoke('orbital:rotateAllTabs', sessionId),
  verifyAllSessionIps: (sessionId) => ipcRenderer.invoke('orbital:verifyAllSessionIps', sessionId),
  tabAction: (payload) => ipcRenderer.invoke('orbital:tabAction', payload),
  captureTabFrame: (payload) => ipcRenderer.invoke('orbital:captureTabFrame', payload),
  exportWorkspace: () => ipcRenderer.invoke('orbital:exportWorkspace'),
  importWorkspace: (rawJson) => ipcRenderer.invoke('orbital:importWorkspace', rawJson),
  updateSettings: (patch) => ipcRenderer.invoke('orbital:updateSettings', patch),
  updateOrganicConfig: (patch) => ipcRenderer.invoke('orbital:updateOrganicConfig', patch),
  clearCooldowns: () => ipcRenderer.invoke('orbital:clearCooldowns'),
  getCrashLog: () => ipcRenderer.invoke('orbital:getCrashLog'),
  clearCrashLog: () => ipcRenderer.invoke('orbital:clearCrashLog'),
  getErrorLogs: () => ipcRenderer.invoke('orbital:getErrorLogs'),
  copyText: (text) => ipcRenderer.invoke('orbital:copyText', text),
  getStorageSummary: () => ipcRenderer.invoke('orbital:getStorageSummary'),
  clearStorageCategory: (category) => ipcRenderer.invoke('orbital:clearStorageCategory', category),
  refreshAdminConfig: () => ipcRenderer.invoke('orbital:refreshAdminConfig'),
  runAllTabsPrivacyCheck: () => ipcRenderer.invoke('orbital:runAllTabsPrivacyCheck'),
  installChromium: () => ipcRenderer.invoke('orbital:installChromium'),
  openExternal: (url) => ipcRenderer.invoke('orbital:openExternal', url),
  onStateUpdated: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('orbital:stateUpdated', fn);
    return () => ipcRenderer.removeListener('orbital:stateUpdated', fn);
  },
  onBrowserInstallLog: (cb) => {
    const fn = (_, line) => cb(line);
    ipcRenderer.on('orbital:browserInstallLog', fn);
    return () => ipcRenderer.removeListener('orbital:browserInstallLog', fn);
  },
});
