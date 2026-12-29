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
  pickPresetForTab,
  resolveScreenGeometry,
} = require('../src/shared/presets');
const { OrbitalStore, normalizeSiteDomain, parseBulkProxyLines } = require('../src/main/storage');
const { buildMixedPoolCandidates } = require('../src/main/proxyEngine');
const { buildContextStealthScript } = require('../src/main/fingerprintEngine');
const { chooseOrganicChannel } = require('../src/main/organicEngine');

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
