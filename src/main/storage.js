'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WORKFLOW_PRESETS } = require('../shared/presets');

const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const SITE_FAIL_REST_MS = 30 * 60 * 1000;

function normalizeSiteDomain(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let input = rawUrl.trim().toLowerCase();
  if (!input) return '';
  if (!input.includes('://')) input = 'https://' + input;
  try {
    const host = new URL(input).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length >= 2) {
      // Collapse subdomains (e.g. blog.site.com -> site.com; keep co.in / com.au 3-part TLDs)
      const sld = parts[parts.length - 2];
      const tld = parts[parts.length - 1];
      if (parts.length >= 3 && sld.length <= 3 && tld.length === 2) {
        return parts.slice(-3).join('.');
      }
      return parts.slice(-2).join('.');
    }
    return host;
  } catch {
    return '';
  }
}

function defaultOrganicConfig() {
  return {
    enabled: false,
    sourceMode: 'MIX', // MIX | SEARCH | SOCIAL | DIRECT
    mixSearchPct: 50,
    mixSocialPct: 30,
    mixDirectPct: 20,
    searchEngines: ['Google', 'Bing', 'DuckDuckGo', 'Yahoo', 'Brave', 'Startpage'],
    keywords: [],
    socialPlatforms: ['Facebook', 'Instagram', 'X', 'Reddit', 'Pinterest', 'Telegram', 'YouTube', 'LinkedIn'],
    homepageFirstChancePct: 25,
    utmTaggingEnabled: false,
    ownSocialUrls: [],
    entryVariant: 'RANDOM', // HOME_ONLY | HOME_PLUS_POST | RANDOM
    outboundShimEnabled: true,
    speedMultiplier: 1.0,
    returningVisitorChancePct: 25,
    internalLinkClickChancePct: 35,
    bounceRatePct: 35,
    dayNightScheduleEnabled: false,
    burstModeEnabled: false,
    zeroGapsGuardEnabled: true,
    geoLockEnabled: false,
    realInputEnabled: true,
  };
}

function normalizeLinkEntries(linkEntries, urlsText = '') {
  const out = [];
  const seen = new Set();
  const pushEntry = (rawUrl, workflowKey = null, customSteps = null) => {
    let clean = String(rawUrl || '').trim();
    if (!clean) return;
    if (!clean.includes('://')) clean = `https://${clean}`;
    try {
      new URL(clean);
    } catch {
      return;
    }
    const key = `${clean.toLowerCase()}|${workflowKey || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      url: clean,
      workflowKey: workflowKey || null,
      customSteps: Array.isArray(customSteps) && customSteps.length ? customSteps : null,
    });
  };
  if (Array.isArray(linkEntries) && linkEntries.length) {
    for (const row of linkEntries) {
      if (row && typeof row === 'object') {
        pushEntry(row.url, row.workflowKey || null, row.customSteps || null);
      } else if (typeof row === 'string') {
        pushEntry(row);
      }
    }
  }
  if (!out.length && urlsText) {
    for (const piece of String(urlsText).split(/[\r\n,]+/)) {
      pushEntry(piece);
    }
  }
  return out;
}

function parseBulkLinksText(rawText) {
  const tokens = String(rawText || '').split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  for (const t of tokens) {
    let clean = t;
    if (!clean.includes('://')) clean = `https://${clean}`;
    try {
      const u = new URL(clean);
      if (!u.hostname || !u.hostname.includes('.')) {
        invalid.push(t);
        continue;
      }
      const norm = u.toString();
      if (!seen.has(norm.toLowerCase())) {
        seen.add(norm.toLowerCase());
        valid.push(norm);
      }
    } catch {
      invalid.push(t);
    }
  }
  return { valid, invalid };
}

function defaultState() {
  return {
    version: 10,
    proxies: [],
    otherIpFolders: ['Other IP'],
    usedIpCooldowns: {}, // { "ip|domain": timestampMs }
    failedProxyRests: {}, // { "proxyId|domain": timestampMs }
    customWorkflows: [],
    schedules: [],
    runReports: [],
    organicVisitLogs: [],
    settings: {
      browserPreference: 'AUTO', // AUTO | CHROME | EDGE | CHROMIUM
      customBrowserPath: '',
      visibleBrowser: true,
      maxConcurrentLiveTabs: 6,
      lowMemoryPause: true,
      ramThresholdPct: 85,
      refreshMinSec: 25,
      refreshMaxSec: 60,
      scrollMinSec: 4,
      scrollMaxSec: 10,
      humanTiming: true,
      smartAutoClick: true,
      randomizedWaits: true,
      hasCompletedWelcome: false,
      proxyNameHide: true,
      theme: 'dark', // dark (default current Orbital palette) | light
      startWithWindows: false,
      seenAdminNotificationKey: '',
      stats: { sessions: 0, tabsOpened: 0, scrolls: 0, clicks: 0, refreshes: 0, lastRunAtMs: 0 },
    },
    organicConfig: defaultOrganicConfig(),
  };
}

class OrbitalStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'orbital-state.json');
    this.state = defaultState();
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const base = defaultState();
        this.state = {
          ...base,
          ...parsed,
          settings: { ...base.settings, ...(parsed.settings || {}), stats: { ...base.settings.stats, ...((parsed.settings && parsed.settings.stats) || {}) } },
          organicConfig: { ...base.organicConfig, ...(parsed.organicConfig || {}) },
        };
      }
    } catch {
      this.state = defaultState();
    }
    this.pruneExpired(Date.now());
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  pruneExpired(now = Date.now()) {
    let changed = false;
    for (const [k, ts] of Object.entries(this.state.usedIpCooldowns || {})) {
      if (!ts || now - ts >= COOLDOWN_MS) {
        delete this.state.usedIpCooldowns[k];
        changed = true;
      }
    }
    for (const [k, ts] of Object.entries(this.state.failedProxyRests || {})) {
      if (!ts || now - ts >= SITE_FAIL_REST_MS) {
        delete this.state.failedProxyRests[k];
        changed = true;
      }
    }
    if (changed) {
      try { this.save(); } catch {}
    }
  }

  markIpUsed(exitIp, siteUrl, now = Date.now()) {
    const cleanIp = String(exitIp || '').trim();
    const domain = normalizeSiteDomain(siteUrl);
    if (!cleanIp || !domain) return;
    this.state.usedIpCooldowns[`${cleanIp}|${domain}`] = now;
    this.save();
  }

  getIpCooldownRemainingMs(exitIp, siteUrl, now = Date.now()) {
    const cleanIp = String(exitIp || '').trim();
    const domain = normalizeSiteDomain(siteUrl);
    if (!cleanIp || !domain) return 0;
    const usedAt = this.state.usedIpCooldowns[`${cleanIp}|${domain}`];
    if (!usedAt) return 0;
    const elapsed = now - usedAt;
    return elapsed < COOLDOWN_MS ? (COOLDOWN_MS - elapsed) : 0;
  }

  markProxyFailedOnSite(proxyId, siteUrl, now = Date.now()) {
    const domain = normalizeSiteDomain(siteUrl);
    if (!proxyId || !domain) return;
    this.state.failedProxyRests[`${proxyId}|${domain}`] = now;
    this.save();
  }

  isProxyRestingForSite(proxyId, siteUrl, now = Date.now()) {
    const domain = normalizeSiteDomain(siteUrl);
    if (!proxyId || !domain) return false;
    const failedAt = this.state.failedProxyRests[`${proxyId}|${domain}`];
    if (!failedAt) return false;
    return (now - failedAt) < SITE_FAIL_REST_MS;
  }

  addOrUpdateProxy(input) {
    const id = input.id || `px_${crypto.randomUUID().slice(0, 10)}`;
    const normalized = {
      id,
      profileName: String(input.profileName || `${input.host}:${input.port}`).trim(),
      section: input.section || 'MY_FIXED', // MY_ROTATING | MY_FIXED | FREE | OTHER_IP
      folderName: input.folderName || 'Other IP',
      protocol: String(input.protocol || 'HTTP').toUpperCase(),
      host: String(input.host || '').trim(),
      port: Number(input.port) || 8080,
      username: String(input.username || '').trim(),
      password: String(input.password || ''),
      country: String(input.country || '').trim().toUpperCase(),
      city: String(input.city || '').trim(),
      rotationPolicy: input.section === 'MY_ROTATING' ? 'PER_SESSION' : (input.rotationPolicy || 'FIXED'),
      enabled: input.enabled !== false,
      source: input.source || (input.section === 'FREE' ? 'MANUAL_FREE' : 'USER'),
      lastTestStatus: input.lastTestStatus || 'UNTESTED',
      lastLatencyMs: input.lastLatencyMs ?? null,
      lastExitIp: input.lastExitIp || '',
      lastTestedAtMs: input.lastTestedAtMs || 0,
      createdAtMs: input.createdAtMs || Date.now(),
    };
    const existingIdx = this.state.proxies.findIndex((p) => p.id === id);
    if (existingIdx >= 0) {
      this.state.proxies[existingIdx] = { ...this.state.proxies[existingIdx], ...normalized };
    } else {
      this.state.proxies.push(normalized);
    }
    if (normalized.section === 'OTHER_IP' && normalized.folderName && !this.state.otherIpFolders.includes(normalized.folderName)) {
      this.state.otherIpFolders.push(normalized.folderName);
    }
    this.save();
    return normalized;
  }

  bulkImportProxies(rawText, destination) {
    const parsed = parseBulkProxyLines(rawText, destination);
    const added = [];
    for (const item of parsed.valid) {
      const dup = this.state.proxies.find(
        (p) =>
          p.section === item.section &&
          (item.section !== 'OTHER_IP' || p.folderName === item.folderName) &&
          p.host.toLowerCase() === item.host.toLowerCase() &&
          p.port === item.port &&
          p.username === item.username,
      );
      if (!dup) {
        added.push(this.addOrUpdateProxy(item));
      }
    }
    return { addedCount: added.length, skippedDuplicates: parsed.valid.length - added.length, invalidLines: parsed.invalid };
  }

  deleteProxy(proxyId) {
    this.state.proxies = this.state.proxies.filter((p) => p.id !== proxyId);
    this.save();
  }

  replaceServerFreeProxies(serverEntries) {
    const kept = this.state.proxies.filter((p) => !(p.section === 'FREE' && p.source === 'SERVER_FREE'));
    const next = serverEntries.map((entry, idx) => ({
      id: entry.id || `srv_${entry.host}_${entry.port}_${idx}`,
      profileName: entry.label || `${entry.country || 'FREE'} ${entry.host}:${entry.port}`,
      section: 'FREE',
      folderName: 'Free Proxy',
      protocol: String(entry.protocol || 'HTTP').toUpperCase(),
      host: String(entry.host).trim(),
      port: Number(entry.port) || 8080,
      username: String(entry.username || ''),
      password: String(entry.password || ''),
      country: String(entry.country || '').toUpperCase(),
      city: String(entry.city || ''),
      rotationPolicy: 'FIXED',
      enabled: true,
      source: 'SERVER_FREE',
      lastTestStatus: 'REACHABLE',
      lastLatencyMs: entry.latencyMs ?? null,
      lastExitIp: entry.exitIp || entry.host,
      lastTestedAtMs: Date.now(),
      createdAtMs: Date.now(),
    }));
    this.state.proxies = [...kept, ...next];
    this.save();
    return next.length;
  }

  saveSchedule(schedule) {
    const item = {
      id: schedule.id || `sch_${crypto.randomUUID().slice(0, 8)}`,
      name: String(schedule.name || 'Scheduled Run').trim(),
      enabled: schedule.enabled !== false,
      isAutoTimeEnabled: Boolean(schedule.isAutoTimeEnabled),
      timeHhMm: String(schedule.timeHhMm || '09:00'),
      earliestStart: String(schedule.earliestStart || '09:00'),
      latestStart: String(schedule.latestStart || '18:00'),
      gapMin: Math.max(1, Number(schedule.gapMin || 15)),
      gapMax: Math.max(1, Number(schedule.gapMax || 45)),
      repeatMask: Number(schedule.repeatMask || 0), // bitmask Mon=1..Sun=64, 0=use repeatMode
      repeatMode: schedule.repeatMode || 'DAILY', // ONCE | DAILY | DAYS_MASK | INTERVAL_MINUTES
      intervalMinutes: Number(schedule.intervalMinutes || 60),
      spec: schedule.spec || {},
      lastRunAtMs: schedule.lastRunAtMs || 0,
      createdAtMs: schedule.createdAtMs || Date.now(),
    };
    const idx = this.state.schedules.findIndex((s) => s.id === item.id);
    if (idx >= 0) this.state.schedules[idx] = item;
    else this.state.schedules.push(item);
    this.save();
    return item;
  }

  deleteSchedule(id) {
    this.state.schedules = this.state.schedules.filter((s) => s.id !== id);
    this.save();
  }

  saveCustomWorkflow(wf) {
    const item = {
      id: wf.id || `wf_${crypto.randomUUID().slice(0, 8)}`,
      name: String(wf.name || 'My Workflow').trim(),
      steps: Array.isArray(wf.steps) && wf.steps.length ? wf.steps : WORKFLOW_PRESETS.FULL_AUTO_AGENT.steps,
      updatedAtMs: Date.now(),
    };
    const idx = this.state.customWorkflows.findIndex((w) => w.id === item.id);
    if (idx >= 0) this.state.customWorkflows[idx] = item;
    else this.state.customWorkflows.push(item);
    this.save();
    return item;
  }

  deleteCustomWorkflow(id) {
    this.state.customWorkflows = this.state.customWorkflows.filter((w) => w.id !== id);
    this.save();
  }

  addOrganicVisitLog(log) {
    if (!Array.isArray(this.state.organicVisitLogs)) this.state.organicVisitLogs = [];
    this.state.organicVisitLogs.unshift({
      id: `olog_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      createdAtMs: Date.now(),
      hourOfDay: new Date().getHours(),
      source: String(log.source || 'DIRECT'),
      engineOrPlatform: String(log.engineOrPlatform || 'Direct'),
      variant: String(log.variant || 'Default'),
      refererUrl: String(log.refererUrl || ''),
      shimUsed: Boolean(log.shimUsed),
      bounced: Boolean(log.bounced),
      scrollDepthPct: Number(log.scrollDepthPct || 0),
      timingsJson: String(log.timingsJson || ''),
      fallbackReason: String(log.fallbackReason || ''),
      personaId: String(log.personaId || ''),
      targetUrl: String(log.targetUrl || ''),
    });
    if (this.state.organicVisitLogs.length > 500) {
      this.state.organicVisitLogs.length = 500;
    }
    this.save();
  }

  clearOrganicVisitLogs() {
    this.state.organicVisitLogs = [];
    this.save();
  }

  exportWorkspaceJson() {
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      app: 'Orbital-PC',
      version: 10,
      proxies: this.state.proxies,
      otherIpFolders: this.state.otherIpFolders,
      customWorkflows: this.state.customWorkflows,
      schedules: this.state.schedules,
      settings: this.state.settings,
      organicConfig: this.state.organicConfig,
    }, null, 2);
  }

  importWorkspaceJson(rawObj) {
    const data = typeof rawObj === 'string' ? JSON.parse(rawObj) : rawObj;
    if (!data || typeof data !== 'object') throw new Error('Invalid workspace backup JSON');
    const base = defaultState();
    if (Array.isArray(data.proxies)) this.state.proxies = data.proxies;
    if (Array.isArray(data.otherIpFolders)) this.state.otherIpFolders = data.otherIpFolders;
    if (Array.isArray(data.customWorkflows)) this.state.customWorkflows = data.customWorkflows;
    if (Array.isArray(data.schedules)) this.state.schedules = data.schedules;
    if (data.settings && typeof data.settings === 'object') {
      this.state.settings = { ...base.settings, ...this.state.settings, ...data.settings };
    }
    if (data.organicConfig && typeof data.organicConfig === 'object') {
      this.state.organicConfig = { ...base.organicConfig, ...data.organicConfig };
    }
    this.save();
    return {
      proxies: this.state.proxies.length,
      schedules: this.state.schedules.length,
      workflows: this.state.customWorkflows.length,
    };
  }

  addRunReport(report) {
    this.state.runReports.unshift({
      id: `rep_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      createdAtMs: Date.now(),
      ...report,
    });
    if (this.state.runReports.length > 200) {
      this.state.runReports.length = 200;
    }
    if (this.state.settings && this.state.settings.stats) {
      this.state.settings.stats.lastRunAtMs = Date.now();
    }
    this.save();
  }

  incrementStats(delta) {
    const s = this.state.settings.stats;
    s.sessions += delta.sessions || 0;
    s.tabsOpened += delta.tabsOpened || 0;
    s.scrolls += delta.scrolls || 0;
    s.clicks += delta.clicks || 0;
    s.refreshes += delta.refreshes || 0;
    if (delta.sessions) s.lastRunAtMs = Date.now();
    this.save();
  }

  getStorageSizesSummary(runtimeSnapshot = { sessions: [] }) {
    const byteLen = (val) => Buffer.byteLength(JSON.stringify(val || null), 'utf8');
    const sessions = (runtimeSnapshot && Array.isArray(runtimeSnapshot.sessions)) ? runtimeSnapshot.sessions : [];
    return {
      settings: { bytes: byteLen({ settings: this.state.settings, organicConfig: this.state.organicConfig }), count: 1 },
      proxies: { bytes: byteLen({ proxies: this.state.proxies, otherIpFolders: this.state.otherIpFolders, usedIpCooldowns: this.state.usedIpCooldowns, failedProxyRests: this.state.failedProxyRests }), count: (this.state.proxies || []).length },
      schedules: { bytes: byteLen(this.state.schedules), count: (this.state.schedules || []).length },
      sessions: { bytes: byteLen(sessions), count: sessions.length },
      reports: { bytes: byteLen({ runReports: this.state.runReports, organicVisitLogs: this.state.organicVisitLogs }), count: (this.state.runReports || []).length + (this.state.organicVisitLogs || []).length },
    };
  }

  clearDataCategory(category) {
    const base = defaultState();
    if (category === 'settings') {
      const keepWelcome = Boolean(this.state.settings && this.state.settings.hasCompletedWelcome);
      this.state.settings = { ...base.settings, hasCompletedWelcome: keepWelcome };
      this.state.organicConfig = base.organicConfig;
    } else if (category === 'proxies') {
      this.state.proxies = [];
      this.state.otherIpFolders = ['Other IP'];
      this.state.usedIpCooldowns = {};
      this.state.failedProxyRests = {};
    } else if (category === 'schedules') {
      this.state.schedules = [];
    } else if (category === 'reports') {
      this.state.runReports = [];
      this.state.organicVisitLogs = [];
      if (this.state.settings && this.state.settings.stats) {
        this.state.settings.stats.lastRunAtMs = 0;
      }
    } else {
      throw new Error(`Unknown storage category: ${category}`);
    }
    this.save();
    return { ok: true, category };
  }
}

function parseBulkProxyLines(rawText, destination = {}) {
  const section = destination.section || 'MY_FIXED';
  const folderName = destination.folderName || 'Other IP';
  const defaultProtocol = String(destination.protocol || 'HTTP').toUpperCase();
  const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];

  for (const line of lines) {
    try {
      let protocol = defaultProtocol;
      let host = '';
      let port = 0;
      let username = '';
      let password = '';

      if (line.includes('://')) {
        const u = new URL(line);
        protocol = u.protocol.replace(':', '').toUpperCase();
        if (protocol === 'SOCKS5H') protocol = 'SOCKS5';
        host = u.hostname;
        port = Number(u.port);
        username = decodeURIComponent(u.username || '');
        password = decodeURIComponent(u.password || '');
      } else if (line.includes('@')) {
        const [credPart, addrPart] = line.split('@');
        const cIdx = credPart.indexOf(':');
        if (cIdx > 0) {
          username = credPart.slice(0, cIdx);
          password = credPart.slice(cIdx + 1);
        }
        const pIdx = addrPart.lastIndexOf(':');
        host = addrPart.slice(0, pIdx);
        port = Number(addrPart.slice(pIdx + 1));
      } else {
        const parts = line.split(':');
        if (parts.length === 2) {
          [host, port] = [parts[0], Number(parts[1])];
        } else if (parts.length >= 4) {
          host = parts[0];
          port = Number(parts[1]);
          username = parts[2];
          password = parts.slice(3).join(':');
        }
      }
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
        invalid.push(line);
        continue;
      }
      valid.push({
        section,
        folderName: section === 'OTHER_IP' ? folderName : section,
        protocol: ['HTTP', 'HTTPS', 'SOCKS5'].includes(protocol) ? protocol : 'HTTP',
        host: host.trim(),
        port,
        username: username.trim(),
        password,
        source: section === 'FREE' ? 'MANUAL_FREE' : 'USER',
        lastTestStatus: 'UNTESTED',
      });
    } catch {
      invalid.push(line);
    }
  }
  return { valid, invalid };
}

module.exports = {
  COOLDOWN_MS,
  SITE_FAIL_REST_MS,
  normalizeSiteDomain,
  normalizeLinkEntries,
  parseBulkLinksText,
  defaultOrganicConfig,
  OrbitalStore,
  parseBulkProxyLines,
};
