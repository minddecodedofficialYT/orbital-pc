'use strict';

const crypto = require('crypto');
const { WORKFLOW_PRESETS, REGION_CATALOG, pickPresetForTab, resolveScreenGeometry, isPrivateOrLocalIp, alignPresetToEngineVersion } = require('../shared/presets');
const { normalizeSiteDomain } = require('./storage');
const { detectAvailableBrowser } = require('./browserFinder');
const { verifyExitIpAndRegion, buildMixedPoolCandidates, isBlockedExfiltrationUrl } = require('./proxyEngine');
const { buildContextStealthScript } = require('./fingerprintEngine');
const { performOrganicEntry } = require('./organicEngine');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(20, ms)));
}

function randRange(min, max) {
  return min + Math.random() * Math.max(0, max - min);
}

/**
 * Slow Stop-and-Read segmented scroll matching Orbital Mobile SlowScrollEngine behaviour.
 */
async function slowReadScrollToPercent(page, targetPct, speedMult = 1.0, isStopped = () => false) {
  const info = await page.evaluate(() => ({
    y: window.scrollY || 0,
    maxY: Math.max(0, (document.documentElement.scrollHeight || document.body.scrollHeight || 0) - window.innerHeight),
    vh: window.innerHeight || 720,
  })).catch(() => ({ y: 0, maxY: 1200, vh: 720 }));

  const targetY = Math.round(info.maxY * Math.max(0, Math.min(100, targetPct)) / 100);
  let curY = info.y;
  if (Math.abs(targetY - curY) < 25) return;

  const dir = targetY >= curY ? 1 : -1;
  while ((dir > 0 ? curY < targetY - 15 : curY > targetY + 15) && !isStopped()) {
    const segFrac = randRange(0.55, 0.80);
    const stepPx = Math.min(Math.abs(targetY - curY), Math.round(info.vh * segFrac));
    const subChunks = Math.max(6, Math.round(stepPx / 48));
    const segDurationMs = Math.round(randRange(1250, 2250) * speedMult);
    const perChunkMs = Math.max(22, Math.round(segDurationMs / subChunks));

    for (let i = 0; i < subChunks && !isStopped(); i++) {
      await page.mouse.wheel(0, dir * Math.round(stepPx / subChunks)).catch(() => {});
      await sleep(perChunkMs);
    }
    curY += dir * stepPx;
    if (!isStopped()) {
      // Natural reading micro-pause between scroll segments
      await sleep(Math.round(randRange(450, 1250) * speedMult));
    }
  }
}

async function dismissCommonOverlays(page) {
  await page.evaluate(() => {
    const confirmRe = /^(yes|i\s*agree|accept|confirm|continue|enter\s*site|i\s*am\s*(over\s*)?18|18\+|21\+)$/i;
    const closeRe = /^(close|dismiss|no\s*thanks|skip|got\s*it|ok|x|×)$/i;
    const btns = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'));
    for (const el of btns) {
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12 || r.top < 0 || r.top > window.innerHeight) continue;
      const txt = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
      if (!txt) continue;
      const inModal = Boolean(el.closest('[role="dialog"], .modal, [class*="modal"], [class*="gate"], [class*="popup"], [class*="overlay"]'));
      if (inModal && confirmRe.test(txt)) {
        el.click();
        return 'gate-confirm';
      }
      if (inModal && closeRe.test(txt)) {
        el.click();
        return 'overlay-close';
      }
    }
    return '';
  }).catch(() => '');
}

async function pickAndClickSameDomainLink(page, seed = 1) {
  const beforeUrl = page.url();
  const hit = await page.evaluate((s) => {
    const curHost = location.hostname.replace(/^www\./, '').toLowerCase();
    const badRe = /(login|signup|register|share|facebook|twitter|whatsapp|download|checkout|cart|payment|mailto:|tel:|javascript:|#|\/tag\/|\/category\/|\/author\/)/i;
    const candidates = [];
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const href = String(a.href || '');
      if (!href.startsWith('http')) continue;
      let u;
      try { u = new URL(href); } catch { continue; }
      const h = u.hostname.replace(/^www\./, '').toLowerCase();
      if (h !== curHost && !h.endsWith('.' + curHost)) continue;
      if (href === location.href || badRe.test(href)) continue;
      const rect = a.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 14) continue;
      const inMain = !a.closest('nav, header, footer, aside, .sidebar');
      const hasImg = Boolean(a.querySelector('img'));
      const txtLen = String(a.innerText || '').trim().length;
      if (!hasImg && txtLen < 4) continue;
      const score = (inMain ? 10 : 3) + (hasImg ? 4 : 0) + (txtLen >= 10 ? 3 : 1);
      candidates.push({ href, score, rect: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 } });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.score - a.score);
    const pool = candidates.slice(0, Math.min(6, candidates.length));
    const chosen = pool[Math.abs(s) % pool.length];
    document.querySelectorAll('[data-wk-picked="1"]').forEach((n) => n.removeAttribute('data-wk-picked'));
    for (const a of anchors) {
      if (a.href === chosen.href) {
        a.setAttribute('data-wk-picked', '1');
        a.removeAttribute('target');
        break;
      }
    }
    return chosen.href;
  }, seed).catch(() => null);

  if (!hit) return { clicked: false, urlChanged: false, href: '' };

  await page.locator('a[data-wk-picked="1"]').first().scrollIntoViewIfNeeded().catch(() => {});
  await page.locator('a[data-wk-picked="1"]').first().click({ timeout: 6000 }).catch(async () => {
    await page.goto(hit, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
  });
  await sleep(2200);
  const afterUrl = page.url();
  if (afterUrl === beforeUrl) {
    await page.goto(hit, { waitUntil: 'domcontentloaded', timeout: 25000, referer: beforeUrl }).catch(() => {});
  }
  return { clicked: true, urlChanged: page.url() !== beforeUrl, href: page.url() };
}

class AutomationRunner {
  constructor(store, emitUpdate) {
    this.store = store;
    this.emitUpdate = emitUpdate;
    this.sessions = new Map(); // sessionId -> session state
    this.abortControllers = new Map();
    this.scheduleTimer = null;
  }

  startSchedulerLoop() {
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    this.scheduleTimer = setInterval(() => this.checkDueSchedules(), 15000);
  }

  stopSchedulerLoop() {
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    this.scheduleTimer = null;
  }

  checkDueSchedules() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const curHhMm = `${hh}:${mm}`;
    const nowMs = Date.now();

    for (const sch of this.store.state.schedules) {
      if (!sch.enabled) continue;
      if (nowMs - (sch.lastRunAtMs || 0) < 60000) continue;

      let due = false;
      if (sch.repeatMode === 'INTERVAL_MINUTES') {
        const gapMs = Math.max(5, Number(sch.intervalMinutes || 60)) * 60000;
        due = nowMs - (sch.lastRunAtMs || 0) >= gapMs;
      } else {
        due = sch.timeHhMm === curHhMm && (nowMs - (sch.lastRunAtMs || 0) > 120000);
      }

      if (due) {
        sch.lastRunAtMs = nowMs;
        if (sch.repeatMode === 'ONCE') sch.enabled = false;
        this.store.save();
        this.startSession({
          ...(sch.spec || {}),
          sessionName: `${sch.name} (Scheduled)`,
        }).catch(() => {});
      }
    }
  }

  getPublicSnapshot() {
    return {
      sessions: Array.from(this.sessions.values()).map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        mode: s.mode,
        targetUrl: s.targetUrl,
        startedAtMs: s.startedAtMs,
        cycles: s.cycles,
        tabsOpened: s.tabsOpened,
        scrolls: s.scrolls,
        clicks: s.clicks,
        errors: s.errors,
        statusMessage: s.statusMessage,
        tabs: s.tabs,
        logs: s.logs.slice(-60),
      })),
    };
  }

  pushSessionLog(session, msg) {
    const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
    session.logs.push(`[${stamp}] ${msg}`);
    if (session.logs.length > 200) session.logs.shift();
    this.emitUpdate(this.getPublicSnapshot());
  }

  async startSession(rawSpec) {
    const { chromium } = require('playwright-core');
    const settings = this.store.state.settings;
    const browserInfo = detectAvailableBrowser(settings.browserPreference, settings.customBrowserPath);
    if (!browserInfo.found) {
      throw new Error('No Chrome, Edge, or Playwright Chromium found. Click "Install Chromium" on Home first.');
    }

    const urls = String(rawSpec.urlsText || '')
      .split(/[\n,]/)
      .map((u) => u.trim())
      .filter(Boolean)
      .map((u) => (u.includes('://') ? u : `https://${u}`));

    if (!urls.length) throw new Error('Enter at least one valid target URL before starting.');

    const sessionId = `ses_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
    const tabCount = Math.max(1, Math.min(20, Number(rawSpec.tabCount || 2)));
    const session = {
      id: sessionId,
      name: rawSpec.sessionName || `Session ${this.store.state.settings.stats.sessions + 1}`,
      status: 'RUNNING',
      mode: rawSpec.mode || 'WORKFLOW',
      workflowPresetId: rawSpec.workflowPresetId || 'ADS_WALA',
      customSteps: Array.isArray(rawSpec.customSteps) ? rawSpec.customSteps : null,
      customJs: String(rawSpec.customJs || ''),
      targetUrl: urls[0],
      urls,
      startedAtMs: Date.now(),
      cycles: 0,
      tabsOpened: 0,
      scrolls: 0,
      clicks: 0,
      errors: 0,
      statusMessage: 'Initializing browser & routing pool...',
      tabs: [],
      logs: [],
      spec: rawSpec,
      contexts: new Set(),
      browser: null,
      stopped: false,
    };

    this.sessions.set(sessionId, session);
    this.store.incrementStats({ sessions: 1 });
    this.pushSessionLog(session, `Starting ${session.name} (${tabCount} tabs, ${rawSpec.deviceMix || 'MIXED'}, ${browserInfo.label})`);

    (async () => {
      try {
        const visible = rawSpec.visibleBrowser !== undefined ? Boolean(rawSpec.visibleBrowser) : Boolean(settings.visibleBrowser);
        session.browser = await chromium.launch({
          executablePath: browserInfo.path,
          headless: !visible,
          args: [
            '--disable-blink-features=AutomationControlled',
            '--no-default-browser-check',
            '--no-first-run',
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
            '--enforce-webrtc-ip-minimum-interfaces',
            '--disable-background-networking',
            '--dns-prefetch-disable',
            '--disable-features=AsyncDns',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
          ],
        });

        const autoMode = Boolean(rawSpec.autoMode);
        const maxCycles = autoMode ? Math.max(1, Number(rawSpec.autoCycles || 5)) : 1;

        for (let cycle = 1; cycle <= maxCycles && !session.stopped; cycle++) {
          session.cycles = cycle;
          session.statusMessage = `Cycle ${cycle}/${maxCycles} running`;
          const usedPresetIds = new Set();

          const poolResult = buildMixedPoolCandidates(
            this.store.state.proxies,
            rawSpec.routing || { mode: 'DIRECT' },
            urls[0],
            this.store,
          );

          if (poolResult.mode === 'PROXY' && poolResult.allExhausted) {
            session.statusMessage = poolResult.reason || 'All proxies resting / in 24h cooldown.';
            this.pushSessionLog(session, session.statusMessage);
            break;
          }

          // Launch tabs staggered to avoid burst fingerprint spikes
          const tabPromises = [];
          const activeCap = Math.min(tabCount, Math.max(1, Number(settings.maxConcurrentLiveTabs || 6)));
          const running = [];

          for (let idx = 0; idx < tabCount && !session.stopped; idx++) {
            const targetUrl = urls[idx % urls.length];
            const proxyCandidate = poolResult.mode === 'PROXY'
              ? poolResult.ordered[idx % poolResult.ordered.length]
              : null;

            const runOne = async () => {
              // Staggered start delay per tab
              await sleep(idx * 1400 + Math.round(Math.random() * 900));
              if (session.stopped) return;
              await this.executeTabLifecycle({
                session,
                tabIndex: idx,
                targetUrl,
                proxyCandidate,
                usedPresetIds,
              });
            };

            const p = runOne().finally(() => {
              const pos = running.indexOf(p);
              if (pos >= 0) running.splice(pos, 1);
            });
            running.push(p);
            tabPromises.push(p);
            if (running.length >= activeCap) {
              await Promise.race(running);
            }
          }

          await Promise.allSettled(tabPromises);
          if (!session.stopped && cycle < maxCycles) {
            const waitCycleMs = Math.round(randRange(4000, 9000));
            session.statusMessage = `Cycle ${cycle} complete. Waiting ${(waitCycleMs / 1000).toFixed(1)}s before fresh wipe & IP...`;
            this.emitUpdate(this.getPublicSnapshot());
            await sleep(waitCycleMs);
          }
        }

        if (!session.stopped && session.status === 'RUNNING') {
          session.status = 'COMPLETED';
          if (!session.statusMessage.includes('cooldown') && !session.statusMessage.includes('exhausted')) {
            session.statusMessage = `Completed (${session.cycles} cycle, ${session.tabsOpened} tabs)`;
          }
        }
      } catch (err) {
        session.status = 'ERROR';
        session.statusMessage = err.message || String(err);
        this.pushSessionLog(session, `Fatal session error: ${session.statusMessage}`);
      } finally {
        for (const ctx of Array.from(session.contexts)) {
          await ctx.close().catch(() => {});
        }
        session.contexts.clear();
        if (session.browser) {
          await session.browser.close().catch(() => {});
          session.browser = null;
        }
        this.store.addRunReport({
          sessionName: session.name,
          targetUrl: session.targetUrl,
          modeOrPreset: session.mode === 'WORKFLOW' ? session.workflowPresetId : session.mode,
          cycles: session.cycles,
          tabsOpened: session.tabsOpened,
          scrolls: session.scrolls,
          clicks: session.clicks,
          errors: session.errors,
          stopReason: session.statusMessage,
          durationSec: Math.round((Date.now() - session.startedAtMs) / 1000),
        });
        this.emitUpdate(this.getPublicSnapshot());
      }
    })();

    return sessionId;
  }

  async executeTabLifecycle({ session, tabIndex, targetUrl, proxyCandidate, usedPresetIds }) {
    const seed = Math.floor(Math.random() * 0x7FFFFFFF);
    const mixChoice = String(session.spec.deviceMix || 'MIXED');
    const category = mixChoice === 'DESKTOP'
      ? 'DESKTOP'
      : mixChoice === 'MOBILE'
        ? 'MOBILE'
        : mixChoice === 'TABLET'
          ? 'TABLET'
          : (tabIndex % 4 === 3 ? 'DESKTOP' : 'MOBILE');

    const tabEntry = {
      id: `tab_${session.cycles}_${tabIndex + 1}`,
      title: `Tab ${tabIndex + 1} (${category})`,
      status: 'Verifying IP...',
      exitIp: proxyCandidate ? 'Verifying...' : 'DIRECT',
      country: '',
      deviceName: '',
      currentUrl: targetUrl,
      stepLabel: 'Preparing',
    };
    session.tabs.push(tabEntry);
    session.tabsOpened += 1;
    this.store.incrementStats({ tabsOpened: 1 });
    this.emitUpdate(this.getPublicSnapshot());

    let context = null;
    try {
      let proxyLaunchConfig = undefined;
      let region = REGION_CATALOG.US;
      let verifiedIp = 'DIRECT';

      if (proxyCandidate) {
        const proxySessId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
        let verified = null;
        for (let attempt = 1; attempt <= (proxyCandidate.section === 'MY_ROTATING' ? 3 : 1); attempt++) {
          if (session.stopped) return;
          try {
            const trySessId = attempt === 1 ? proxySessId : crypto.randomUUID().replace(/-/g, '').slice(0, 10);
            const res = await verifyExitIpAndRegion(proxyCandidate, trySessId);
            if (isPrivateOrLocalIp(res.exitIp)) {
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: rejected private/local exit IP ${res.exitIp}`);
              continue;
            }
            const remMs = this.store.getIpCooldownRemainingMs(res.exitIp, targetUrl);
            if (remMs > 0) {
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: exit IP ${res.exitIp} in 24h cooldown for ${normalizeSiteDomain(targetUrl)}, retrying...`);
              continue;
            }
            verified = res;
            break;
          } catch (vErr) {
            this.pushSessionLog(session, `Tab ${tabIndex + 1}: verify attempt ${attempt} failed (${vErr.message})`);
            if (attempt < 3) await sleep(1500);
          }
        }
        if (!verified) {
          this.store.markProxyFailedOnSite(proxyCandidate.id, targetUrl);
          tabEntry.status = 'Proxy Verify Failed';
          tabEntry.exitIp = 'Blocked (Fail-Closed)';
          session.errors += 1;
          this.emitUpdate(this.getPublicSnapshot());
          return;
        }
        verifiedIp = verified.exitIp;
        const catalogReg = REGION_CATALOG[verified.countryCode] || REGION_CATALOG.US;
        region = {
          country: verified.countryCode,
          locale: verified.locale || catalogReg.locale,
          timezone: verified.timezone || catalogReg.timezone,
          lat: Number.isFinite(Number(verified.lat)) ? Number(verified.lat) : catalogReg.lat,
          lon: Number.isFinite(Number(verified.lon)) ? Number(verified.lon) : catalogReg.lon,
        };
        tabEntry.exitIp = verifiedIp;
        tabEntry.country = verified.countryCode;
        const protoScheme = String(proxyCandidate.protocol || 'HTTP').toLowerCase();
        proxyLaunchConfig = {
          server: `${protoScheme === 'https' ? 'https' : (protoScheme === 'socks5' ? 'socks5' : 'http')}://${proxyCandidate.host}:${proxyCandidate.port}`,
          username: verified.username || undefined,
          password: verified.password || undefined,
        };
        // Mark exit IP used on this website for 24h cooldown rule
        this.store.markIpUsed(verifiedIp, targetUrl);
        this.pushSessionLog(session, `Tab ${tabIndex + 1}: verified IP ${verifiedIp} (${verified.countryCode} · ${region.timezone})`);
      } else {
        tabEntry.country = 'DIRECT';
      }

      const engineVersion = session.browser && typeof session.browser.version === 'function'
        ? session.browser.version()
        : '';
      const rawPreset = pickPresetForTab(category, region.country || 'US', seed, usedPresetIds);
      const preset = alignPresetToEngineVersion(rawPreset, engineVersion);
      usedPresetIds.add(preset.id);
      tabEntry.deviceName = preset.name;
      const geom = resolveScreenGeometry(preset, seed);

      const hasCoords = Number.isFinite(Number(region.lat)) && Number.isFinite(Number(region.lon));
      const geoJitterLat = ((seed % 200) - 100) * 0.0001;
      const geoJitterLon = (((seed >> 8) % 200) - 100) * 0.0001;

      context = await session.browser.newContext({
        userAgent: preset.userAgent,
        viewport: { width: geom.viewportWidth, height: geom.viewportHeight },
        screen: { width: geom.screenWidth, height: geom.screenHeight },
        deviceScaleFactor: preset.dpr || 2,
        isMobile: geom.isMobile,
        hasTouch: !preset.category.includes('DESKTOP'),
        locale: region.locale || 'en-US',
        timezoneId: region.timezone || 'America/New_York',
        ...(hasCoords ? {
          geolocation: {
            latitude: Number(region.lat) + geoJitterLat,
            longitude: Number(region.lon) + geoJitterLon,
            accuracy: 35 + (seed % 40),
          },
          permissions: ['geolocation'],
        } : {}),
        proxy: proxyLaunchConfig,
        extraHTTPHeaders: {
          'Accept-Language': `${region.locale || 'en-US'},${(region.locale || 'en').split('-')[0]};q=0.9`,
        },
      });
      session.contexts.add(context);

      const isProxyActive = Boolean(proxyCandidate);
      await context.route('**/*', async (route) => {
        try {
          const req = route.request();
          if (isBlockedExfiltrationUrl(req.url(), isProxyActive)) {
            await route.abort('blockedbyclient');
            return;
          }
          const hdrs = req.headers();
          if (hdrs && Object.prototype.hasOwnProperty.call(hdrs, 'x-requested-with')) {
            const cleaned = { ...hdrs };
            delete cleaned['x-requested-with'];
            await route.continue({ headers: cleaned });
            return;
          }
          await route.continue();
        } catch {
          try { await route.continue(); } catch {}
        }
      });

      const initJs = buildContextStealthScript({
        preset,
        geometry: geom,
        region,
        seed,
        engineVersion,
        verifiedExitIp: isProxyActive ? verifiedIp : '',
        isProxyMode: isProxyActive,
      });
      await context.addInitScript(initJs);
      const page = await context.newPage();

      // Organic Entry or direct navigation
      const orgCfg = session.spec.organic || this.store.state.organicConfig;
      if (orgCfg && orgCfg.enabled) {
        tabEntry.status = 'Organic Entry';
        tabEntry.stepLabel = 'Organic pre-entry';
        this.emitUpdate(this.getPublicSnapshot());
        const orgRes = await performOrganicEntry({
          page,
          targetUrl,
          config: orgCfg,
          logFn: (m) => this.pushSessionLog(session, `Tab ${tabIndex + 1}: ${m}`),
          isStopped: () => session.stopped,
        });
        tabEntry.status = orgRes.entryType;
      } else {
        tabEntry.status = 'Loading Target';
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      }
      tabEntry.currentUrl = page.url();
      this.emitUpdate(this.getPublicSnapshot());

      // Execute Workflow / Mode steps
      const steps = session.customSteps && session.customSteps.length
        ? session.customSteps
        : (WORKFLOW_PRESETS[session.workflowPresetId] || WORKFLOW_PRESETS.ADS_WALA).steps;

      if (session.mode === 'CUSTOM_JS' && session.customJs) {
        tabEntry.stepLabel = 'Running Custom JS';
        await page.evaluate((code) => { try { eval(code); } catch (e) {} }, session.customJs);
        await sleep(3000);
      } else {
        const speedMult = orgCfg && orgCfg.enabled ? Math.max(0.7, Math.min(1.4, Number(orgCfg.speedMultiplier || 1))) : 1.0;
        for (let sIdx = 0; sIdx < steps.length && !session.stopped; sIdx++) {
          const st = steps[sIdx];
          const label = String(st.label || '');
          const low = label.toLowerCase();
          tabEntry.stepLabel = `Step ${sIdx + 1}/${steps.length}: ${label}`;
          tabEntry.currentUrl = page.url();
          this.emitUpdate(this.getPublicSnapshot());

          if (low.startsWith('randomized waits')) {
            const m = low.match(/(\d+)\s*-\s*(\d+)/);
            const lo = m ? Number(m[1]) : 4;
            const hi = m ? Number(m[2]) : 12;
            const sec = randRange(lo, hi) * speedMult;
            // Subtle micro-pointer move mid-wait
            await sleep(sec * 500);
            await page.mouse.move(randRange(60, geom.viewportWidth - 60), randRange(120, geom.viewportHeight - 120)).catch(() => {});
            await sleep(sec * 500);
          } else if (low.startsWith('wait ')) {
            const m = low.match(/(\d+)/);
            const sec = (m ? Number(m[1]) : 4) * speedMult;
            await sleep(sec * 1000);
          } else if (low.startsWith('scroll')) {
            const rMatch = low.match(/(\d+)\s*-\s*(\d+)/);
            const sMatch = low.match(/(\d+)/);
            const pct = low.includes('bottom') ? 95 : (rMatch ? Math.round(randRange(Number(rMatch[1]), Number(rMatch[2]))) : (sMatch ? Number(sMatch[1]) : 50));
            await slowReadScrollToPercent(page, pct, speedMult, () => session.stopped);
            session.scrolls += 1;
            this.store.incrementStats({ scrolls: 1 });
          } else if (low.includes('overlay') || low.includes('dismiss banners')) {
            await dismissCommonOverlays(page);
            await sleep(900);
          } else if (low.includes('open post') || low.includes('internal link') || low.includes('smart auto-click') || low.includes('ad link click')) {
            const res = await pickAndClickSameDomainLink(page, seed + sIdx);
            if (res.clicked) {
              session.clicks += 1;
              this.store.incrementStats({ clicks: 1 });
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: clicked link -> ${res.href}`);
            }
          } else if (low.startsWith('go back')) {
            await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
            await sleep(1200);
          } else if (low.includes('landing activity')) {
            await slowReadScrollToPercent(page, 35, speedMult, () => session.stopped);
            await sleep(randRange(4000, 8000) * speedMult);
            await slowReadScrollToPercent(page, 68, speedMult, () => session.stopped);
            session.scrolls += 2;
            this.store.incrementStats({ scrolls: 2 });
          } else if (low.includes('pause scroll')) {
            await sleep(randRange(2000, 4000) * speedMult);
          } else {
            await sleep(1800 * speedMult);
          }
        }
      }

      tabEntry.status = session.stopped ? 'Stopped' : 'Done & Wiped';
      tabEntry.stepLabel = session.stopped ? 'Stopped by user' : 'Cycle complete · profile wiped';
      this.pushSessionLog(session, `Tab ${tabIndex + 1}: finished cleanly — wiping isolated profile & cookies.`);
    } catch (err) {
      tabEntry.status = 'Error';
      tabEntry.stepLabel = err.message || 'Tab error';
      session.errors += 1;
      this.pushSessionLog(session, `Tab ${tabIndex + 1} error: ${err.message}`);
    } finally {
      // Full wipe: closing Playwright BrowserContext completely discards cookies, cache, storage & IDB
      if (context) {
        session.contexts.delete(context);
        await context.close().catch(() => {});
      }
      this.emitUpdate(this.getPublicSnapshot());
    }
  }

  async stopSession(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.stopped = true;
    s.status = 'STOPPED';
    s.statusMessage = 'Stopped manually (profile wiped)';
    for (const ctx of Array.from(s.contexts)) {
      await ctx.close().catch(() => {});
    }
    s.contexts.clear();
    if (s.browser) {
      await s.browser.close().catch(() => {});
      s.browser = null;
    }
    this.emitUpdate(this.getPublicSnapshot());
    return true;
  }

  async deleteSession(sessionId) {
    await this.stopSession(sessionId);
    this.sessions.delete(sessionId);
    this.emitUpdate(this.getPublicSnapshot());
    return true;
  }
}

module.exports = { AutomationRunner, slowReadScrollToPercent };
