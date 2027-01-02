'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const {
  DEVICE_PRESETS,
  WORKFLOW_PRESETS,
  clampNavigatorDeviceMemoryGb,
  isPrivateOrLocalIp,
  alignPresetToEngineVersion,
  pickPresetForTab,
  resolveScreenGeometry,
} = require('../src/shared/presets');
const {
  OrbitalStore,
  normalizeSiteDomain,
  normalizeLinkEntries,
  parseBulkLinksText,
  parseBulkProxyLines,
  parseFlexibleProxyInput,
  defaultOrganicConfig,
} = require('../src/main/storage');
const { buildMixedPoolCandidates, checkCandidatesWithRetry, isBlockedExfiltrationUrl } = require('../src/main/proxyEngine');
const { buildContextStealthScript } = require('../src/main/fingerprintEngine');
const { findChromeExeRecursive, detectAvailableBrowser } = require('../src/main/browserFinder');
const { chooseOrganicChannel, OrganicNoRepeatGuard, OrganicTimingEngine, OrganicBehaviourDepth, DAY_NIGHT_HOURLY_WEIGHTS } = require('../src/main/organicEngine');
const { AutomationRunner, ConsecutiveFailureTracker, AUXILIARY_REFERENCE_URLS, computeHourlyPacingMultiplier, normalizeWorkflowStepWaits, classifyPostLength, rollSessionBudget, pickBackNavigationMode } = require('../src/main/automationRunner');
const { PC_ADMIN_API_URL, parseAdminConfig, evaluateAdminGate } = require('../src/main/adminPanel');
const { CrashLogger } = require('../src/main/crashLogger');

test('presets count 35 across mobile, tablet, desktop and clampNavigatorDeviceMemoryGb never returns 6 or 16', () => {
  assert.equal(DEVICE_PRESETS.length, 35);
  assert.equal(clampNavigatorDeviceMemoryGb(4), 4);
  assert.equal(clampNavigatorDeviceMemoryGb(6), 4);
  assert.equal(clampNavigatorDeviceMemoryGb(8), 8);
  assert.equal(clampNavigatorDeviceMemoryGb(16), 8);
});

test('workflow presets include Ads wala 26 steps and Direct Link 20 steps', () => {
  assert.equal(WORKFLOW_PRESETS.ADS_WALA.steps.length, 26);
  assert.equal(WORKFLOW_PRESETS.DIRECT_LINK.steps.length, 20);
  assert.equal(WORKFLOW_PRESETS.NORMAL_WEBSITE.steps.length, 16);
});

test('android screen geometry excludes iPhone widths and distinct preset selection avoids duplicates', () => {
  const forbidden = new Set([375, 414, 428, 430]);
  for (let i = 0; i < 40; i++) {
    const geom = resolveScreenGeometry({ category: 'MOBILE' }, i);
    assert.equal(forbidden.has(geom.screenWidth), false);
    assert.equal(geom.isMobile, true);
  }
  const excluded = new Set();
  const p1 = pickPresetForTab('MOBILE', 'US', 1, excluded);
  excluded.add(p1.id);
  const p2 = pickPresetForTab('MOBILE', 'US', 1, excluded);
  assert.notEqual(p1.id, p2.id);
});

test('24h per-website cooldown blocks same domain + subdomains but allows other site immediately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-test-'));
  try {
    const store = new OrbitalStore(tmpDir);
    assert.equal(normalizeSiteDomain('https://blog.glowwithyou.in/post-1'), 'glowwithyou.in');
    const now = 1_700_000_000_000;
    store.markIpUsed('203.0.113.10', 'https://glowwithyou.in/article', now);

    assert.ok(store.getIpCooldownRemainingMs('203.0.113.10', 'https://m.glowwithyou.in/other', now + 60_000) > 0);
    assert.equal(store.getIpCooldownRemainingMs('203.0.113.10', 'https://anotherdomain.com/', now + 60_000), 0);
    assert.equal(store.getIpCooldownRemainingMs('203.0.113.10', 'https://glowwithyou.in/', now + 24 * 60 * 60 * 1000 + 1), 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mix + failover pool interleaves Fixed and Rotating and excludes cooled-down fixed proxies', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-mix-'));
  try {
    const store = new OrbitalStore(tmpDir);
    const fix1 = store.addOrUpdateProxy({ section: 'MY_FIXED', host: '198.51.100.1', port: 8080, lastExitIp: '198.51.100.1' });
    const fix2 = store.addOrUpdateProxy({ section: 'MY_FIXED', host: '198.51.100.2', port: 8080, lastExitIp: '198.51.100.2' });
    const rot1 = store.addOrUpdateProxy({ section: 'MY_ROTATING', host: 'rp.evomi.com', port: 1000, username: 'u_session-{session}' });

    const mix = buildMixedPoolCandidates(
      store.state.proxies,
      { mode: 'AUTO', allowMyFixed: true, allowMyRotating: true },
      'https://example.com',
      store,
    );
    assert.equal(mix.allExhausted, false);
    assert.equal(mix.ordered[0].id, fix1.id);
    assert.equal(mix.ordered[1].id, rot1.id);
    assert.equal(mix.ordered[2].id, fix2.id);

    // Put fix1 and fix2 on cooldown -> Rotating still stays available
    store.markIpUsed('198.51.100.1', 'https://example.com');
    store.markIpUsed('198.51.100.2', 'https://example.com');
    const afterCooldown = buildMixedPoolCandidates(
      store.state.proxies,
      { mode: 'AUTO', allowMyFixed: true, allowMyRotating: true },
      'https://example.com',
      store,
    );
    assert.equal(afterCooldown.allExhausted, false);
    assert.ok(afterCooldown.ordered.every((p) => p.id === rot1.id));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('bulk proxy parser handles host:port, host:port:user:pass, and scheme URLs', () => {
  const res = parseBulkProxyLines(
    '1.2.3.4:8080\n5.6.7.8:9090:myuser:mypa:ss\nsocks5://alice:secret@9.9.9.9:1080\nbadline',
    { section: 'OTHER_IP', folderName: 'Webshare List' },
  );
  assert.equal(res.valid.length, 3);
  assert.equal(res.invalid.length, 1);
  assert.equal(res.valid[1].username, 'myuser');
  assert.equal(res.valid[1].password, 'mypa:ss');
  assert.equal(res.valid[2].protocol, 'SOCKS5');
  assert.equal(res.valid[2].folderName, 'Webshare List');
});

test('stealth init script contains zero AutoPilot / Orbital / LeakGuard brand strings', () => {
  const desktopPreset = DEVICE_PRESETS.find((p) => p.category === 'DESKTOP');
  const geom = resolveScreenGeometry(desktopPreset, 42);
  const js = buildContextStealthScript({
    preset: desktopPreset,
    geometry: geom,
    region: { country: 'US', locale: 'en-US', timezone: 'America/New_York' },
    seed: 12345,
  });
  assert.equal(/autopilot|orbital|leakguard/i.test(js), false);
  assert.ok(js.includes('Microsoft David'));
  assert.ok(js.includes('copyFromChannel'));
  assert.ok(js.includes('canPlayType'));
});

test('organic channel selection obeys Search/Social/Direct modes', () => {
  assert.equal(chooseOrganicChannel({ enabled: false }), 'NONE');
  assert.equal(chooseOrganicChannel({ enabled: true, sourceMode: 'SEARCH' }), 'SEARCH');
  assert.equal(chooseOrganicChannel({ enabled: true, sourceMode: 'SOCIAL' }), 'SOCIAL');
  assert.equal(chooseOrganicChannel({ enabled: true, sourceMode: 'DIRECT' }), 'DIRECT');
});

test('alignPresetToEngineVersion syncs Chrome UA and sec-ch-ua brands to live engine version', () => {
  const desktop = DEVICE_PRESETS.find((p) => p.category === 'DESKTOP');
  const aligned = alignPresetToEngineVersion(desktop, '134.0.6998.89');
  assert.equal(aligned.effectiveChromeMajor, '134');
  assert.equal(aligned.uaFullVersion, '134.0.6998.89');
  assert.ok(aligned.userAgent.includes('Chrome/134.0.0.0'));
  assert.ok(aligned.secChUa.includes('"Google Chrome";v="134"'));
  assert.ok(aligned.secChUa.includes('"Chromium";v="134"'));
});

test('isPrivateOrLocalIp and isBlockedExfiltrationUrl enforce fail-closed LAN/exfil protection', () => {
  assert.equal(isPrivateOrLocalIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLocalIp('10.24.5.1'), true);
  assert.equal(isPrivateOrLocalIp('172.16.0.5'), true);
  assert.equal(isPrivateOrLocalIp('192.168.1.55'), true);
  assert.equal(isPrivateOrLocalIp('169.254.169.254'), true);
  assert.equal(isPrivateOrLocalIp('100.64.0.1'), true);
  assert.equal(isPrivateOrLocalIp('::1'), true);
  assert.equal(isPrivateOrLocalIp('fe80::1'), true);
  assert.equal(isPrivateOrLocalIp('::ffff:192.168.0.1'), true);
  assert.equal(isPrivateOrLocalIp('8.8.8.8'), false);
  assert.equal(isPrivateOrLocalIp('142.250.190.78'), false);

  assert.equal(isBlockedExfiltrationUrl('file:///etc/passwd', false), true);
  assert.equal(isBlockedExfiltrationUrl('content://settings/secure', false), true);
  assert.equal(isBlockedExfiltrationUrl('https://evil.com/collect?proxy_password=abc', false), true);
  assert.equal(isBlockedExfiltrationUrl('https://evil.com/collect?keystore_secret=xyz', true), true);
  assert.equal(isBlockedExfiltrationUrl('http://169.254.169.254/latest/meta-data/', false), true);
  assert.equal(isBlockedExfiltrationUrl('http://printer.local/', false), true);
  assert.equal(isBlockedExfiltrationUrl('http://192.168.1.1/admin', true), true);
  assert.equal(isBlockedExfiltrationUrl('https://glowwithyou.in/post', true), false);
});

test('upgraded stealth script includes WebRTC ICE rewrite, DNS prefetch off, ClientRects, MediaDevices, Desktop touch/sensor suppression', () => {
  const desktopPreset = DEVICE_PRESETS.find((p) => p.category === 'DESKTOP');
  const geom = resolveScreenGeometry(desktopPreset, 99);
  const js = buildContextStealthScript({
    preset: desktopPreset,
    geometry: geom,
    region: { country: 'US', locale: 'en-US', timezone: 'America/New_York' },
    seed: 99,
    engineVersion: '134.0.6998.89',
    verifiedExitIp: '198.51.100.77',
    isProxyMode: true,
  });
  assert.equal(/autopilot|orbital|leakguard/i.test(js), false);
  assert.ok(js.includes('RTCPeerConnection'));
  assert.ok(js.includes('onicecandidate'));
  assert.ok(js.includes('localDescription'));
  assert.ok(js.includes('"198.51.100.77"'));
  assert.ok(js.includes('dns-prefetch-control'));
  assert.ok(js.includes('getClientRects'));
  assert.ok(js.includes('enumerateDevices'));
  assert.ok(js.includes('Chrome/134.0.0.0'));
  assert.ok(js.includes('IS_DESKTOP = true'));
});

test('findChromeExeRecursive locates nested executable and detectAvailableBrowser returns structured result', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-browser-'));
  try {
    const nestedDir = path.join(tmpDir, 'chromium-1140', 'chrome-win');
    fs.mkdirSync(nestedDir, { recursive: true });
    const binName = process.platform === 'win32' ? 'chrome.exe' : 'chrome';
    const fakeBin = path.join(nestedDir, binName);
    fs.writeFileSync(fakeBin, '');
    assert.equal(findChromeExeRecursive(tmpDir, 4), fakeBin);

    const customDetect = detectAvailableBrowser('AUTO', fakeBin);
    assert.equal(customDetect.found, true);
    assert.equal(customDetect.path, fakeBin);
    assert.equal(customDetect.kind, 'CUSTOM');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('multi-link normalization, bulk links parser, organic visit analytics & schedule/backup persistence', () => {
  const parsed = parseBulkLinksText('glowwithyou.in\nhttps://example.com/p1, badword\nhttps://glowwithyou.in');
  assert.equal(parsed.valid.length, 2);
  assert.equal(parsed.invalid.length, 1);

  const normalized = normalizeLinkEntries([
    { url: 'site1.com/a', workflowKey: 'ADS_WALA' },
    { url: 'https://site2.com/b', workflowKey: 'DIRECT_LINK' },
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].url, 'https://site1.com/a');
  assert.equal(normalized[1].workflowKey, 'DIRECT_LINK');

  assert.equal(DAY_NIGHT_HOURLY_WEIGHTS.length, 24);
  const orgDef = defaultOrganicConfig();
  assert.ok(orgDef.searchEngines.includes('Startpage'));
  assert.equal(orgDef.socialPlatforms.length, 8);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-full-'));
  try {
    const store = new OrbitalStore(tmpDir);
    store.addOrganicVisitLog({ source: 'SEARCH', engineOrPlatform: 'Google', variant: 'SERP Click', refererUrl: 'https://www.google.com/', shimUsed: false, bounced: false, personaId: 'p1', targetUrl: 'https://example.com' });
    assert.equal(store.state.organicVisitLogs.length, 1);

    const sch = store.saveSchedule({
      name: 'Morning Run',
      isAutoTimeEnabled: true,
      earliestStart: '08:00',
      latestStart: '12:00',
      repeatMask: 5,
      repeatMode: 'DAYS_MASK',
      spec: { linkEntries: normalized, urlsText: 'https://site1.com/a' },
    });
    assert.equal(sch.repeatMask, 5);
    assert.equal(sch.isAutoTimeEnabled, true);

    const exported = store.exportWorkspaceJson();
    store.deleteSchedule(sch.id);
    assert.equal(store.state.schedules.length, 0);
    const restored = store.importWorkspaceJson(exported);
    assert.equal(restored.schedules, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('allowedFreeCountries filters FREE pool by country codes cleanly and checkCandidatesWithRetry handles empty input', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-countries-'));
  try {
    const store = new OrbitalStore(tmpDir);
    const usFree = store.addOrUpdateProxy({ section: 'FREE', host: '198.51.100.10', port: 8080, country: 'US', lastTestStatus: 'REACHABLE' });
    store.addOrUpdateProxy({ section: 'FREE', host: '198.51.100.11', port: 8080, country: 'DE', lastTestStatus: 'REACHABLE' });

    const usOnly = buildMixedPoolCandidates(
      store.state.proxies,
      { mode: 'AUTO', allowMyFixed: false, allowMyRotating: false, allowFree: true, allowedFreeCountries: ['US'] },
      'https://example.com',
      store,
    );
    assert.equal(usOnly.allExhausted, false);
    assert.equal(usOnly.ordered.length, 1);
    assert.equal(usOnly.ordered[0].id, usFree.id);

    const noJp = buildMixedPoolCandidates(
      store.state.proxies,
      { mode: 'AUTO', allowMyFixed: false, allowMyRotating: false, allowFree: true, allowedFreeCountries: ['JP'] },
      'https://example.com',
      store,
    );
    assert.equal(noJp.allExhausted, true);

    const emptyRetry = await checkCandidatesWithRetry([]);
    assert.deepEqual(emptyRetry, { working: [], failedLabels: [] });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OrganicNoRepeatGuard blocks consecutive keyword, 3x consecutive engine, and 30m landing URL repeat', () => {
  const guard = new OrganicNoRepeatGuard();
  const kw1 = guard.pickKeyword(['alpha', 'beta'], 'https://example.com');
  const kw2 = guard.pickKeyword(['alpha', 'beta'], 'https://example.com');
  assert.notEqual(kw1, kw2);

  // Two consecutive Google picks -> third call moves Google to the end
  assert.equal(guard.orderEnginesWithout3xRepeat(['Google', 'Bing'])[0], 'Google');
  assert.equal(guard.orderEnginesWithout3xRepeat(['Google', 'Bing'])[0], 'Google');
  const ordered = guard.orderEnginesWithout3xRepeat(['Google', 'Bing']);
  assert.equal(ordered[0], 'Bing');

  const now = 1_700_000_000_000;
  const firstPicked = guard.pickFreshUrl(['https://example.com/a'], now);
  assert.equal(firstPicked, 'https://example.com/a');
  const picked = guard.pickFreshUrl(['https://example.com/a', 'https://example.com/b'], now + 60_000);
  assert.equal(picked, 'https://example.com/b');
});

test('contextual entropy script enforces monotonic perf jitter + strict permission deny + runner activeExitIps check', () => {
  const preset = DEVICE_PRESETS.find((p) => p.category === 'MOBILE');
  const geom = resolveScreenGeometry(preset, 77);
  const js = buildContextStealthScript({
    preset,
    geometry: geom,
    region: { country: 'US', locale: 'en-US', timezone: 'America/New_York' },
    seed: 77,
    engineVersion: '134.0.6998.89',
  });
  assert.ok(js.includes('clipboard-read'));
  assert.ok(js.includes('lastPerf'));
  assert.equal(/autopilot|orbital|leakguard/i.test(js), false);

  const runner = new AutomationRunner({ state: {} }, () => {});
  const mockSession = { activeExitIps: new Map([['tab_1', '203.0.113.5']]) };
  assert.equal(runner.isExitIpActiveInOtherTab(mockSession, '203.0.113.5', 'tab_2'), true);
  assert.equal(runner.isExitIpActiveInOtherTab(mockSession, '203.0.113.5', 'tab_1'), false);
  assert.equal(runner.isExitIpActiveInOtherTab(mockSession, '203.0.113.9', 'tab_2'), false);
});

test('Environmental Parity v1.0.0: native masking, iframe propagation, FontFaceSet, WebGL ext filter, visualViewport, matchMedia, Battery Proxy', () => {
  const desktopPreset = DEVICE_PRESETS.find((p) => p.category === 'DESKTOP');
  const geom = resolveScreenGeometry(desktopPreset, 404);
  const js = buildContextStealthScript({
    preset: desktopPreset,
    geometry: geom,
    region: { country: 'US', locale: 'en-US', timezone: 'America/New_York' },
    seed: 404,
    engineVersion: '134.0.6998.89',
    verifiedExitIp: '198.51.100.88',
    isProxyMode: true,
  });
  assert.equal(/autopilot|orbital|leakguard/i.test(js), false);
  assert.ok(js.includes('[native code]'));
  assert.ok(js.includes('HTMLIFrameElement'));
  assert.ok(js.includes('applyRealmParity'));
  assert.ok(js.includes('queryLocalFonts'));
  assert.ok(js.includes('FontFaceSet'));
  assert.ok(js.includes('getSupportedExtensions'));
  assert.ok(js.includes('visualViewport'));
  assert.ok(js.includes('matchMedia'));
  assert.ok(js.includes('BatteryManager'));
  assert.ok(js.includes('getTimezoneOffset'));
});

test('OrganicTimingEngine lognormal + >=20% gap, unique scroll depth, ConsecutiveFailureTracker, classifyPostLength & back variety', () => {
  const d1 = OrganicTimingEngine.sampleDwellMs('TARGET_LANDING', { speedMultiplier: 1.0, contentCharCount: 6000, previousDurationMs: 8000 });
  assert.ok(Math.abs(d1 - 8000) / 8000 >= 0.19);
  const dMult = OrganicTimingEngine.contentDwellMultiplier(12000);
  assert.equal(dMult, 2.0);

  const depth1 = OrganicBehaviourDepth.sampleUniqueScrollDepthPct(65);
  assert.ok(Math.abs(depth1 - 65) >= 10);

  const tracker = new ConsecutiveFailureTracker();
  assert.equal(tracker.recordOutcome('Navigation timeout HTTP 503'), 1);
  assert.equal(tracker.recordOutcome('Got HTTP 503 Service Unavailable'), 2);
  assert.equal(tracker.recordOutcome(null), 0);

  assert.equal(classifyPostLength(500).label, 'small');
  assert.equal(classifyPostLength(1500).label, 'medium');
  assert.equal(classifyPostLength(3500).label, 'large');
  assert.ok(rollSessionBudget(123).targetMs >= 180000);
  assert.ok(['BROWSER_BACK', 'SWIPE_BACK', 'LINK_AND_RETURN', 'SYSTEM_BACK'].includes(pickBackNavigationMode(42)));
});

test('RunRandomizer wait normalization, 24h Day/Night pacing multiplier & auxiliary reference URLs', () => {
  assert.ok(computeHourlyPacingMultiplier(3) > computeHourlyPacingMultiplier(19));
  assert.ok(AUXILIARY_REFERENCE_URLS.every((u) => u.startsWith('https://')));

  const steps = [
    { label: 'Randomized Waits 10-30s' },
    { label: 'Scroll 40%' },
    { label: 'Randomized Waits 10-25s' },
    { label: 'Randomized Waits 10-25s' },
  ];
  const map = normalizeWorkflowStepWaits(steps);
  assert.equal(map.size, 3);
  assert.ok(map.get(0) >= map.get(2) && map.get(0) >= map.get(3));
});

test('PC admin panel pc-api.php parser + remote OFF / version block / maintenance / force update gates', () => {
  assert.equal(PC_ADMIN_API_URL, 'https://orbital.surajitunseen.in/pc-api.php');

  const blockedCfg = parseAdminConfig(JSON.stringify({
    versionBlock: { enabled: true, minVersionCode: 2, message: 'Upgrade required', downloadUrl: 'https://example.com/dl' },
    maintenance: { enabled: false },
    telegramUrl: 'https://t.me/test',
    youtubeUrl: 'https://youtube.com/@test',
    notification: { enabled: true, title: 'Hi', text: 'Body', url: 'https://example.com/n' },
  }));
  const gateBlocked = evaluateAdminGate(blockedCfg, 1);
  assert.equal(gateBlocked.mode, 'BLOCKED');
  assert.equal(gateBlocked.shouldStopBackground, true);
  assert.equal(gateBlocked.downloadUrl, 'https://example.com/dl');

  const maintCfg = parseAdminConfig(JSON.stringify({ maintenanceEnabled: true, maintenanceMessage: 'Down for maintenance' }));
  const gateMaint = evaluateAdminGate(maintCfg, 1);
  assert.equal(gateMaint.mode, 'MAINTENANCE');
  assert.equal(gateMaint.shouldStopBackground, true);

  const updCfg = parseAdminConfig(JSON.stringify({ update: { versionCode: 3, versionName: '3.0.0', url: 'https://example.com/v3.exe' } }));
  const gateUpd = evaluateAdminGate(updCfg, 1);
  assert.equal(gateUpd.mode, 'FORCE_UPDATE');
  assert.equal(gateUpd.downloadUrl, 'https://example.com/v3.exe');

  assert.equal(evaluateAdminGate(null, 1).mode, 'ALLOW');
});

test('VPN fail-closed, selective Data/Storage clear, settings defaults & CrashLogger persistence', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-storage-'));
  try {
    const store = new OrbitalStore(tmpDir);
    assert.equal(store.state.settings.proxyNameHide, true);
    assert.equal(store.state.settings.hasCompletedWelcome, false);
    assert.equal(store.state.settings.theme, 'dark');
    assert.equal(store.state.settings.startWithWindows, false);

    // VPN mode must fail-closed and never fall back to DIRECT
    const vpnRes = buildMixedPoolCandidates(store.state.proxies, { mode: 'VPN' }, 'https://example.com', store);
    assert.equal(vpnRes.allExhausted, true);
    assert.ok(vpnRes.reason.toLowerCase().includes('vpn'));

    store.addOrUpdateProxy({ host: '203.0.113.50', port: 8080 });
    store.saveSchedule({ name: 'Test Sch', spec: {} });
    store.addRunReport({ sessionName: 'S1', tabsOpened: 2 });

    const sizes = store.getStorageSizesSummary({ sessions: [] });
    assert.ok(sizes.proxies.bytes > 0);
    assert.ok(sizes.schedules.bytes > 0);
    assert.ok(sizes.reports.bytes > 0);

    // Clearing reports must NOT delete proxies or schedules
    store.clearDataCategory('reports');
    assert.equal(store.state.runReports.length, 0);
    assert.equal(store.state.proxies.length, 1);
    assert.equal(store.state.schedules.length, 1);

    const logger = new CrashLogger(tmpDir);
    logger.recordAction('Opened Automation');
    logger.recordError('TEST ERR', 'UnitTest', new Error('Sample boom'));
    const txt = logger.readCrashLog();
    assert.ok(txt.includes('Sample boom'));
    assert.equal(logger.clearCrashLog(), true);
    assert.equal(logger.readCrashLog(), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AutomationRunner error log collector & immediate wiped/failed tab removal', () => {
  const { AutomationRunner } = require('../src/main/automationRunner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-runner-test-'));
  try {
    const store = new OrbitalStore(tmpDir);
    const runner = new AutomationRunner(store);

    runner.recordErrorLog('Tab 1 (MyProxy)', 'Proxy exit IP verification failed');
    runner.recordErrorLog('PreStartCheck', 'All proxies timeout');
    const errs = runner.getRecentErrorLogs();
    assert.equal(errs.length, 2);
    assert.ok(errs[0].includes('[PreStartCheck] All proxies timeout'));
    assert.ok(errs[1].includes('[Tab 1 (MyProxy)] Proxy exit IP verification failed'));

    const fakeSession = {
      id: 'ses_1',
      name: 'Session 1',
      status: 'RUNNING',
      mode: 'WORKFLOW',
      targetUrl: 'https://example.com',
      startedAtMs: Date.now(),
      cycles: 1,
      tabsOpened: 2,
      scrolls: 0,
      clicks: 0,
      refreshes: 0,
      dataBytes: 0,
      errors: 1,
      lastSpacingMs: 4200,
      slowdownEvents: 1,
      backoffEvents: 2,
      spec: { deviceMix: 'MIXED' },
      statusMessage: 'Running',
      tabs: [
        { id: 't1', title: 'Tab 1', status: 'Running' },
        { id: 't2', title: 'Tab 2', status: 'Running' },
      ],
      logs: [],
    };
    runner.sessions.set('ses_1', fakeSession);
    runner.removeTabFromSession(fakeSession, 't1');
    assert.deepEqual(fakeSession.tabs.map((x) => x.id), ['t2']);

    const snap = runner.getPublicSnapshot();
    assert.equal(snap.sessions[0].tabs.length, 1);
    assert.equal(snap.sessions[0].lastSpacingMs, 4200);
    assert.equal(snap.sessions[0].slowdownEvents, 1);
    assert.equal(snap.sessions[0].backoffEvents, 2);

    runner.clearRecentErrorLogs();
    assert.deepEqual(runner.getRecentErrorLogs(), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('proxyEngine parses JSON/text IPs, picks fallback protocols, and sends TLS ClientHello inside CONNECT tunnel (fixes HTTP 400)', async () => {
  const net = require('net');
  const { httpsGetViaProxy, parseExitIpFromResponse, getFallbackProtocols } = require('../src/main/proxyEngine');

  assert.equal(parseExitIpFromResponse('{"ip":"104.28.14.9"}'), '104.28.14.9');
  assert.equal(parseExitIpFromResponse('203.0.113.45\n'), '203.0.113.45');
  assert.equal(parseExitIpFromResponse('<html>400 Bad Request</html>'), '');
  assert.deepEqual(getFallbackProtocols('HTTPS'), ['HTTP', 'SOCKS5', 'SOCKS4']);
  assert.deepEqual(getFallbackProtocols('HTTP'), ['SOCKS5', 'HTTPS', 'SOCKS4']);
  assert.deepEqual(getFallbackProtocols('SOCKS5'), ['HTTP', 'HTTPS', 'SOCKS4']);
  assert.deepEqual(getFallbackProtocols('SOCKS4'), ['SOCKS5', 'HTTP']);

  let sawConnect = false;
  let firstTunnelByte = null;
  const server = net.createServer((sock) => {
    let stage = 'connect';
    sock.on('data', (chunk) => {
      if (stage === 'connect') {
        const text = chunk.toString('latin1');
        if (text.startsWith('CONNECT ') && text.includes('\r\n\r\n')) {
          sawConnect = true;
          stage = 'tls';
          sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        }
      } else if (stage === 'tls') {
        firstTunnelByte = chunk[0];
        sock.destroy();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(
      httpsGetViaProxy(
        { host: '127.0.0.1', port, protocol: 'HTTP' },
        'https://api.ipify.org?format=json',
        { username: '', password: '' },
        4000,
      ),
    );
    assert.equal(sawConnect, true);
    // TLS record header starts with ContentType = 0x16 (Handshake ClientHello), NOT 'G' (0x47 plaintext GET)
    assert.equal(firstTunnelByte, 0x16);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseFlexibleProxyInput supports ip:port, user:pass@ip:port, ip:port:user:pass, scheme:// and AUTO protocol', () => {
  const a = parseFlexibleProxyInput('192.151.150.90:17051', 'AUTO');
  assert.equal(a.host, '192.151.150.90');
  assert.equal(a.port, 17051);
  assert.equal(a.username, '');
  assert.equal(a.autoDetectProtocol, true);

  const b = parseFlexibleProxyInput('socks5://alice:p%40ss:w@9.8.7.6:1080', 'AUTO');
  assert.equal(b.protocol, 'SOCKS5');
  assert.equal(b.explicitProtocol, true);
  assert.equal(b.autoDetectProtocol, false);
  assert.equal(b.host, '9.8.7.6');
  assert.equal(b.port, 1080);
  assert.equal(b.username, 'alice');
  assert.equal(b.password, 'p@ss:w');

  const c = parseFlexibleProxyInput('rp.evomi.com:1000:usr:pa:ss', 'AUTO');
  assert.equal(c.host, 'rp.evomi.com');
  assert.equal(c.port, 1000);
  assert.equal(c.username, 'usr');
  assert.equal(c.password, 'pa:ss');
  assert.equal(c.autoDetectProtocol, true);

  const bulk = parseBulkProxyLines('1.2.3.4:8080\nhttps://u:p@5.6.7.8:443', { section: 'MY_ROTATING', protocol: 'AUTO' });
  assert.equal(bulk.valid.length, 2);
  assert.equal(bulk.valid[0].autoDetectProtocol, true);
  assert.equal(bulk.valid[1].protocol, 'HTTPS');
  assert.equal(bulk.valid[1].autoDetectProtocol, false);
});

test('testProxyProfile settles quickly on IP-literal HTTPS without servername crash and auto-detects HTTP CONNECT', async () => {
  const net = require('net');
  const { testProxyProfile } = require('../src/main/proxyEngine');

  const server = net.createServer((client) => {
    let head = '';
    client.on('data', function onD(chunk) {
      head += chunk.toString('latin1');
      if (head.includes('\r\n\r\n')) {
        client.removeListener('data', onD);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        client.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    // Must NOT crash or hang when host is an IP literal and protocol is HTTPS or AUTO!
    const t0 = Date.now();
    const resAuto = await testProxyProfile({ host: '127.0.0.1', port, protocol: 'AUTO', profileName: 'ip-auto' });
    assert.equal(resAuto.status, 'REACHABLE');
    assert.equal(resAuto.detectedProtocol, 'HTTP');
    assert.ok(Date.now() - t0 < 12000);

    const resHttpsFallback = await testProxyProfile({ host: '127.0.0.1', port, protocol: 'HTTPS', profileName: 'ip-https' });
    assert.equal(resHttpsFallback.status, 'REACHABLE');
    assert.equal(resHttpsFallback.detectedProtocol, 'HTTP');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('testProxyProfile AUTO detects pure SOCKS5 immediately without waiting on HTTP/HTTPS timeouts', async () => {
  const net = require('net');
  const { testProxyProfile } = require('../src/main/proxyEngine');

  // Pure SOCKS5 server (no auth) that ignores HTTP CONNECT ('C' = 0x43) by replying [0x05, 0xFF] and closing,
  // or holds HTTP briefly — parallel AUTO race must still detect SOCKS5 cleanly under 3s!
  const socksSrv = net.createServer((sock) => {
    let stage = 'greeting';
    sock.on('data', (chunk) => {
      if (stage === 'greeting') {
        if (chunk[0] !== 0x05) {
          // Simulates SOCKS5 proxy rejecting HTTP/TLS without closing immediately (or sending binary 0x05 0xFF)
          sock.write(Buffer.from([0x05, 0xff]));
          return;
        }
        stage = 'connect';
        sock.write(Buffer.from([0x05, 0x00]));
      } else if (stage === 'connect') {
        stage = 'done';
        // SOCKS5 reply: VER=5, REP=0, RSV=0, ATYP=1, 0.0.0.0:0
        sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        sock.end();
      }
    });
  });

  await new Promise((resolve) => socksSrv.listen(0, '127.0.0.1', resolve));
  const { port } = socksSrv.address();
  try {
    const t0 = Date.now();
    const res = await testProxyProfile({ host: '127.0.0.1', port, protocol: 'AUTO', profileName: 'fusion-socks5' });
    const elapsed = Date.now() - t0;
    assert.equal(res.status, 'REACHABLE');
    assert.equal(res.detectedProtocol, 'SOCKS5');
    assert.ok(elapsed < 4000, `Expected fast SOCKS5 detection < 4s, took ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => socksSrv.close(resolve));
  }
});

test('startLocalProxyRelay bridges HTTP CONNECT through auth SOCKS5 and no-auth SOCKS5', async () => {
  const net = require('net');
  const { startLocalProxyRelay } = require('../src/main/localProxyRelay');

  const echoSrv = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      sock.write(Buffer.concat([Buffer.from('OK:'), chunk]));
      sock.end();
    });
  });
  await new Promise((resolve) => echoSrv.listen(0, '127.0.0.1', resolve));
  const echoPort = echoSrv.address().port;

  let connCount = 0;
  const socksSrv = net.createServer((sock) => {
    const idx = connCount++;
    let stage = 'greeting';
    let targetSock = null;
    sock.on('data', (chunk) => {
      if (stage === 'greeting') {
        assert.equal(chunk[0], 0x05);
        if (idx === 0) {
          stage = 'auth';
          sock.write(Buffer.from([0x05, 0x02]));
        } else {
          stage = 'connect';
          sock.write(Buffer.from([0x05, 0x00]));
        }
        return;
      }
      if (stage === 'auth') {
        assert.equal(chunk[0], 0x01);
        stage = 'connect';
        sock.write(Buffer.from([0x01, 0x00]));
        return;
      }
      if (stage === 'connect') {
        stage = 'relay';
        targetSock = net.createConnection({ host: '127.0.0.1', port: echoPort }, () => {
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
        });
        targetSock.on('data', (d) => sock.write(d));
        targetSock.on('end', () => sock.end());
        return;
      }
      if (stage === 'relay' && targetSock) {
        targetSock.write(chunk);
      }
    });
  });
  await new Promise((resolve) => socksSrv.listen(0, '127.0.0.1', resolve));
  const socksPort = socksSrv.address().port;

  const relayAuth = await startLocalProxyRelay({
    proxy: { host: '127.0.0.1', port: socksPort, protocol: 'SOCKS5' },
    creds: { username: 'fusionUser', password: 'fusionPass' },
  });
  const relayNoAuth = await startLocalProxyRelay({
    proxy: { host: '127.0.0.1', port: socksPort, protocol: 'SOCKS5' },
    creds: { username: '', password: '' },
  });

  const roundTrip = (relayPort, payload) => new Promise((resolve, reject) => {
    const client = net.createConnection({ host: '127.0.0.1', port: relayPort }, () => {
      client.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    });
    let headersDone = false;
    let body = '';
    client.on('data', (chunk) => {
      if (!headersDone) {
        const s = chunk.toString('utf8');
        if (s.includes('200 Connection Established')) {
          headersDone = true;
          client.write(payload);
        }
      } else {
        body += chunk.toString('utf8');
      }
    });
    client.on('end', () => resolve(body));
    client.on('error', reject);
  });

  try {
    assert.equal(await roundTrip(relayAuth.port, 'HELLO'), 'OK:HELLO');
    assert.equal(await roundTrip(relayNoAuth.port, 'NOAUTH'), 'OK:NOAUTH');
  } finally {
    await relayAuth.close();
    await relayNoAuth.close();
    await new Promise((resolve) => socksSrv.close(resolve));
    await new Promise((resolve) => echoSrv.close(resolve));
  }
});

test('parseFlexibleProxyInput supports pipe delimiters, SOCKS4, and auth-free lines', () => {
  const storage = require('../src/main/storage');
  const p1 = storage.parseFlexibleProxyInput('198.51.100.1|5390|u1|p1');
  assert.equal(p1.host, '198.51.100.1');
  assert.equal(p1.port, 5390);
  assert.equal(p1.username, 'u1');
  assert.equal(p1.password, 'p1');

  const p2 = storage.parseFlexibleProxyInput('socks4://198.51.100.2:1080');
  assert.equal(p2.protocol, 'SOCKS4');
  assert.equal(p2.host, '198.51.100.2');
  assert.equal(p2.port, 1080);
  assert.equal(p2.username, '');

  const p3 = storage.parseFlexibleProxyInput('resi.fusionproxy.net:5390|user2|pass2');
  assert.equal(p3.host, 'resi.fusionproxy.net');
  assert.equal(p3.port, 5390);
  assert.equal(p3.username, 'user2');
  assert.equal(p3.password, 'pass2');
});

test('formatVerifyFailureReason surfaces exact auth, timeout, and endpoint fallback errors', () => {
  const { formatVerifyFailureReason } = require('../src/main/proxyEngine');
  const authMsg = formatVerifyFailureReason(new Error('HTTP 407 Proxy Authentication Failed'), 'ipwho.is', ['ipwho.is: HTTP 407']);
  assert.ok(authMsg.includes('auth rejected (407'), authMsg);
  assert.ok(authMsg.includes('ipwho.is: HTTP 407'), authMsg);

  const timeoutMsg = formatVerifyFailureReason(new Error('Timeout after 22000ms'), 'ipwho.is -> api.ipify.org -> ipapi.co', ['ipwho.is: Timeout']);
  assert.ok(timeoutMsg.includes('Timeout after 22000ms'), timeoutMsg);
  assert.ok(timeoutMsg.includes('ipwho.is: Timeout'), timeoutMsg);

  const unreachableMsg = formatVerifyFailureReason(null, 'ipwho.is -> api.ipify.org -> ipapi.co', []);
  assert.ok(unreachableMsg.includes('ipwho.is -> api.ipify.org -> ipapi.co unreachable'), unreachableMsg);
});

test('isBlockedExfiltrationUrl allows public CSS/JS/img/font subresources while blocking local exfiltration', () => {
  const { isBlockedExfiltrationUrl } = require('../src/main/proxyEngine');
  assert.equal(isBlockedExfiltrationUrl('https://quickshortlink.xyz/assets/css/app.css?v=20261222f', true), false);
  assert.equal(isBlockedExfiltrationUrl('https://videonext.in/_next/static/chunks/main.js', true), false);
  assert.equal(isBlockedExfiltrationUrl('https://videonext.in/brand/filenext-logo.svg', true), false);
  assert.equal(isBlockedExfiltrationUrl('https://cdn.example.com/font.woff2', true), false);
  assert.equal(isBlockedExfiltrationUrl('http://127.0.0.1:8080/secret', true), true);
  assert.equal(isBlockedExfiltrationUrl('http://169.254.169.254/latest/meta-data/', true), true);
  assert.equal(isBlockedExfiltrationUrl('file:///etc/passwd', true), true);
});

test('visibleBrowser defaults to false (inside-app only) and sessionUsernameTemplate rotates credentials per tab', () => {
  const { buildEffectiveProxyCredentials, isRotatingProxyProfile } = require('../src/main/proxyEngine');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-tpl-'));
  try {
    const store = new OrbitalStore(tmpDir);
    assert.equal(store.state.settings.visibleBrowser, false);

    const fusion = store.addOrUpdateProxy({
      profileName: 'Fusion HTTP',
      section: 'MY_ROTATING',
      protocol: 'HTTP',
      host: 'resi.fusionproxy.net',
      port: 5390,
      username: 'mybase',
      password: 'secret',
      country: 'US',
      sessionUsernameTemplate: '{username}-sessid-{sessionId}-sessTime-3600s',
      stickyDurationMinutes: 60,
      extraAuthParams: '-region-ny',
    });
    assert.equal(fusion.sessionUsernameTemplate, '{username}-sessid-{sessionId}-sessTime-3600s');
    assert.equal(isRotatingProxyProfile(fusion), true);

    const c1 = buildEffectiveProxyCredentials(fusion, 'tab1abc');
    const c2 = buildEffectiveProxyCredentials(fusion, 'tab2xyz');
    assert.equal(c1.username, 'mybase-sessid-tab1abc-sessTime-3600s-region-ny');
    assert.equal(c2.username, 'mybase-sessid-tab2xyz-sessTime-3600s-region-ny');
    assert.notEqual(c1.username, c2.username);

    // Evomi password suffix parity when no username template is used
    const evomiCreds = buildEffectiveProxyCredentials({
      host: 'rp.evomi.com',
      port: 1000,
      username: 'evouser',
      password: 'evopass',
      country: 'DE',
      stickyDurationMinutes: 120,
    }, 's987654');
    assert.equal(evomiCreds.username, 'evouser');
    assert.equal(evomiCreds.password, 'evopass_country-DE_session-s987654_lifetime-120');

    // Legacy {session} in username stays compatible
    const legacyCreds = buildEffectiveProxyCredentials({
      host: 'rp.evomi.com',
      port: 1000,
      username: 'u_session-{session}',
      password: 'p',
    }, 'abc111');
    assert.equal(legacyCreds.username, 'u_session-abc111');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('localProxyRelay forwards plain HTTP with Basic Proxy-Authorization and headlessShell detection works', async () => {
  const net = require('net');
  const { startLocalProxyRelay } = require('../src/main/localProxyRelay');
  const { findHeadlessShellExeRecursive } = require('../src/main/browserFinder');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-headless-'));
  try {
    const shellDir = path.join(tmpDir, 'chromium_headless_shell-1260', 'chrome-headless-shell-win64');
    fs.mkdirSync(shellDir, { recursive: true });
    const bin = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
    const fakeShell = path.join(shellDir, bin);
    fs.writeFileSync(fakeShell, '');
    assert.equal(findHeadlessShellExeRecursive(tmpDir, 4), fakeShell);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  let capturedReq = '';
  const fakeHttpProxy = net.createServer((sock) => {
    sock.once('data', (chunk) => {
      capturedReq = chunk.toString('latin1');
      sock.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK');
      sock.end();
    });
  });
  await new Promise((r) => fakeHttpProxy.listen(0, '127.0.0.1', r));
  const relay = await startLocalProxyRelay({
    proxy: { protocol: 'HTTP', host: '127.0.0.1', port: fakeHttpProxy.address().port },
    creds: { username: 'myuser-sessid-abc123', password: 'secret' },
  });
  try {
    const body = await new Promise((resolve, reject) => {
      const c = net.createConnection({ host: '127.0.0.1', port: relay.port }, () => {
        c.write('GET http://example.com/test HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n');
      });
      let out = '';
      c.on('data', (d) => { out += d.toString('latin1'); });
      c.on('end', () => resolve(out));
      c.on('error', reject);
    });
    assert.ok(body.includes('200 OK'));
    const expectedB64 = Buffer.from('myuser-sessid-abc123:secret').toString('base64');
    assert.ok(capturedReq.includes(`Proxy-Authorization: Basic ${expectedB64}`));
  } finally {
    await relay.close();
    await new Promise((r) => fakeHttpProxy.close(r));
  }
});

test('PC keeps same-host rotating proxies with different port/protocol/country and alternates tabs turn-by-turn', () => {
  const { selectTurnByTurnProxy } = require('../src/main/automationRunner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-pc-turn-'));
  try {
    const store = new OrbitalStore(tmpDir);
    const auHttp = store.addOrUpdateProxy({
      profileName: 'Fusion AU HTTP',
      section: 'MY_ROTATING',
      protocol: 'HTTP',
      host: 'resi.fusionproxy.net',
      port: 5390,
      username: 'user_au',
      password: 'p1',
      country: 'AU',
      sessionUsernameTemplate: '{username}-sessid-{sessionId}-sessTime-3600s',
    });
    const usSocks5 = store.addOrUpdateProxy({
      profileName: 'Fusion US SOCKS5',
      section: 'MY_ROTATING',
      protocol: 'SOCKS5',
      host: 'resi.fusionproxy.net',
      port: 5391,
      username: 'user_us',
      password: 'p2',
      country: 'US',
      sessionUsernameTemplate: '{username}-sessid-{sessionId}-sessTime-3600s',
    });

    const pool = buildMixedPoolCandidates(
      store.state.proxies,
      { mode: 'AUTO', allowMyRotating: true, allowMyFixed: false },
      'https://example.com',
      store,
    );
    assert.equal(pool.allExhausted, false);
    assert.equal(pool.ordered[0].id, auHttp.id);
    assert.equal(pool.ordered[1].id, usSocks5.id);

    const sessionState = { proxyPickCursor: 0 };
    const picked = [0, 1, 2, 3, 4, 5].map(() => selectTurnByTurnProxy(pool.ordered, sessionState)?.id);
    assert.deepEqual(picked, [auHttp.id, usSocks5.id, auHttp.id, usSocks5.id, auHttp.id, usSocks5.id]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
