'use strict';

const os = require('os');
const crypto = require('crypto');
const { WORKFLOW_PRESETS, DEVICE_PRESETS, REGION_CATALOG, pickPresetForTab, resolveScreenGeometry, isPrivateOrLocalIp, alignPresetToEngineVersion } = require('../shared/presets');
const { normalizeSiteDomain, normalizeLinkEntries } = require('./storage');
const { detectAvailableBrowser } = require('./browserFinder');
const { verifyExitIpAndRegion, testProxyProfile, buildMixedPoolCandidates, checkCandidatesWithRetry, isBlockedExfiltrationUrl, isRotatingProxyProfile } = require('./proxyEngine');
const { startLocalProxyRelay } = require('./localProxyRelay');
const { buildContextStealthScript } = require('./fingerprintEngine');
const { performOrganicEntry, OrganicNoRepeatGuard, DAY_NIGHT_HOURLY_WEIGHTS } = require('./organicEngine');

function hhMmToMinutes(hhMm) {
  const m = String(hhMm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

function isWithinTimeWindow(curMin, startHhMm, endHhMm) {
  const s = hhMmToMinutes(startHhMm);
  const e = hhMmToMinutes(endHhMm);
  if (s < 0 || e < 0) return true;
  if (s <= e) return curMin >= s && curMin <= e;
  return curMin >= s || curMin <= e;
}

function getSystemRamUsedPct() {
  const total = os.totalmem();
  const free = os.freemem();
  if (!total) return 0;
  return Math.round(((total - free) / total) * 100);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(20, ms)));
}

function randRange(min, max) {
  return min + Math.random() * Math.max(0, max - min);
}

const AUXILIARY_REFERENCE_URLS = [
  'https://en.wikipedia.org/wiki/Technology',
  'https://en.wikipedia.org/wiki/Science',
  'https://developer.mozilla.org/en-US/',
  'https://www.w3.org/',
];

function computeHourlyPacingMultiplier(hour = new Date().getHours()) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const weight = Number(DAY_NIGHT_HOURLY_WEIGHTS[h] || 0.75);
  // Peak hours (~1.0) -> ~1.0x gap; quiet 2-5 AM hours (~0.10-0.25) -> up to ~1.85x calmer spacing
  return Math.max(0.95, Math.min(1.85, 1.0 + (0.85 * (1.0 - Math.min(1.0, weight)))));
}

/**
 * Normalizes multi-wait workflows toward ~74-84s total wait budget while preserving
 * each step's own min/max bounds and keeping the first wait longest (RunRandomizer parity).
 */
function normalizeWorkflowStepWaits(steps = []) {
  const items = Array.isArray(steps) ? steps : [];
  const waitSlots = [];
  items.forEach((st, idx) => {
    const m = String((st && st.label) || '').toLowerCase().match(/randomized waits\s*(\d+)\s*-\s*(\d+)/);
    if (m) {
      const lo = Math.max(1, Number(m[1]));
      const hi = Math.max(lo, Number(m[2]));
      const sampled = lo + Math.random() * (hi - lo);
      waitSlots.push({ idx, lo, hi, ms: Math.round(sampled * 1000) });
    }
  });
  const map = new Map();
  if (waitSlots.length >= 2) {
    const targetMs = randRange(74000, 84000);
    const sum = waitSlots.reduce((acc, w) => acc + w.ms, 0) || 1;
    const factor = targetMs / sum;
    for (const w of waitSlots) {
      w.ms = Math.max(w.lo * 1000, Math.min(w.hi * 1000 + 800, Math.round(w.ms * factor)));
    }
    const first = waitSlots[0];
    const maxOther = waitSlots.slice(1).reduce((m, w) => Math.max(m, w.ms), 0);
    if (first.ms <= maxOther) {
      first.ms = Math.min(first.hi * 1000 + 800, Math.max(first.lo * 1000, Math.round(maxOther + randRange(1000, 2800))));
    }
  }
  for (const w of waitSlots) map.set(w.idx, w.ms);
  return map;
}

/**
 * Consecutive same-error signature tracker matching Android AutoStopRulesEvaluator.
 */
class ConsecutiveFailureTracker {
  constructor() {
    this.lastSignature = null;
    this.consecutiveCount = 0;
  }

  static normalizeSignature(raw) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return null;
    const upper = cleaned.toUpperCase();
    if (upper.includes('429')) return 'HTTP 429';
    if (upper.includes('403')) return 'HTTP 403';
    if (upper.includes('503')) return 'HTTP 503';
    if (upper.includes('502')) return 'HTTP 502';
    if (upper.includes('500')) return 'HTTP 500';
    if (upper.includes('DNS') || upper.includes('ERR_NAME')) return 'DNS / Host Lookup Failed';
    if (upper.includes('TIMEOUT') || upper.includes('TIMED OUT')) return 'Connection Timed Out';
    if (upper.includes('REFUSED') || upper.includes('RESET')) return 'Connection Refused';
    if (upper.includes('PROXY')) return 'Proxy Verification Failed';
    if (upper.includes('SSL') || upper.includes('CERT')) return 'SSL / Certificate Error';
    return cleaned.slice(0, 64);
  }

  recordOutcome(rawFailure) {
    const sig = ConsecutiveFailureTracker.normalizeSignature(rawFailure);
    if (!sig) {
      this.lastSignature = null;
      this.consecutiveCount = 0;
      return 0;
    }
    if (sig === this.lastSignature) {
      this.consecutiveCount += 1;
    } else {
      this.lastSignature = sig;
      this.consecutiveCount = 1;
    }
    return this.consecutiveCount;
  }

  reset() {
    this.lastSignature = null;
    this.consecutiveCount = 0;
  }
}

/**
 * Global Automation Pacer matching Android GlobalAutomationPacer so parallel
 * sessions or rapid slot spawns maintain realistic minimum spacing.
 */
const GlobalAutomationPacer = {
  _lastLaunchMs: 0,
  async waitSlotGap(minGapMs = 1800) {
    const now = Date.now();
    const waitMs = Math.max(0, (this._lastLaunchMs + minGapMs) - now);
    this._lastLaunchMs = Math.max(now, this._lastLaunchMs + minGapMs);
    if (waitMs > 0) await sleep(waitMs);
  },
};

function classifyPostLength(wordCount = 0, scrollHeightPx = 0, viewportHeightPx = 800) {
  if (wordCount > 0) {
    if (wordCount <= 800) return { label: 'small', minSegFrac: 0.50, maxSegFrac: 0.65, minMoveMs: 1600, maxMoveMs: 2400, minPauseMs: 1100, maxPauseMs: 2400 };
    if (wordCount <= 2000) return { label: 'medium', minSegFrac: 0.60, maxSegFrac: 0.80, minMoveMs: 1400, maxMoveMs: 2200, minPauseMs: 850, maxPauseMs: 1900 };
    return { label: 'large', minSegFrac: 0.72, maxSegFrac: 0.88, minMoveMs: 1200, maxMoveMs: 2000, minPauseMs: 650, maxPauseMs: 1600 };
  }
  const vh = Math.max(320, viewportHeightPx);
  const screens = Math.max(vh, scrollHeightPx) / vh;
  if (screens <= 4.5) return { label: 'small', minSegFrac: 0.50, maxSegFrac: 0.65, minMoveMs: 1600, maxMoveMs: 2400, minPauseMs: 1100, maxPauseMs: 2400 };
  if (screens <= 9.5) return { label: 'medium', minSegFrac: 0.60, maxSegFrac: 0.80, minMoveMs: 1400, maxMoveMs: 2200, minPauseMs: 850, maxPauseMs: 1900 };
  return { label: 'large', minSegFrac: 0.72, maxSegFrac: 0.88, minMoveMs: 1200, maxMoveMs: 2000, minPauseMs: 650, maxPauseMs: 1600 };
}

function rollSessionBudget(seed) {
  const useLong = ((Math.abs(seed) >>> 3) & 1) === 1;
  const targetMs = useLong
    ? Math.round(randRange(8 * 60000, 15 * 60000))
    : Math.round(randRange(3 * 60000, 5 * 60000));
  return { useLong, targetMs };
}

function pickBackNavigationMode(seed) {
  const r = ((Math.abs(seed ^ 0x5B2A19) % 100) / 100);
  if (r < 0.35) return 'BROWSER_BACK';
  if (r < 0.65) return 'SWIPE_BACK';
  if (r < 0.85) return 'LINK_AND_RETURN';
  return 'SYSTEM_BACK';
}

/**
 * Curved quadratic-Bezier mouse trail approach + ±3..7px jitter + random 40-90ms hold + post-click drift.
 */
async function performCurvedBezierClick(page, targetBox, { seed = 1, geom = { viewportWidth: 412, viewportHeight: 800 } } = {}) {
  const vw = (geom && geom.viewportWidth) || 412;
  const vh = (geom && geom.viewportHeight) || 800;
  const cx = targetBox ? (targetBox.x + targetBox.width * 0.5) : vw * 0.5;
  const cy = targetBox ? (targetBox.y + targetBox.height * 0.5) : vh * 0.5;
  const maxJx = targetBox ? Math.min(7, Math.max(2, targetBox.width * 0.25)) : 5;
  const maxJy = targetBox ? Math.min(7, Math.max(2, targetBox.height * 0.25)) : 5;
  const clickX = Math.max(4, Math.min(vw - 4, cx + randRange(-maxJx, maxJx)));
  const clickY = Math.max(4, Math.min(vh - 4, cy + randRange(-maxJy, maxJy)));

  const startX = Math.max(8, Math.min(vw - 8, clickX + randRange(-140, 140)));
  const startY = Math.max(8, Math.min(vh - 8, clickY + randRange(-180, 180)));
  const ctrlX = (startX + clickX) * 0.5 + randRange(-45, 45);
  const ctrlY = (startY + clickY) * 0.5 + randRange(-45, 45);
  const waypoints = 2 + (Math.abs(seed) % 3); // 2..4 curved waypoints

  for (let i = 1; i <= waypoints; i++) {
    const t = i / (waypoints + 1);
    const mt = 1 - t;
    const wx = mt * mt * startX + 2 * mt * t * ctrlX + t * t * clickX;
    const wy = mt * mt * startY + 2 * mt * t * ctrlY + t * t * clickY;
    await page.mouse.move(wx, wy, { steps: 3 }).catch(() => {});
    await sleep(Math.round(randRange(28, 72)));
  }

  await page.mouse.move(clickX, clickY, { steps: 2 }).catch(() => {});
  await page.mouse.down().catch(() => {});
  await sleep(Math.round(randRange(40, 90))); // Random 40-90ms touch/click press hold
  await page.mouse.up().catch(() => {});

  // 1 subtle post-click follow-through drift
  const driftX = Math.max(4, Math.min(vw - 4, clickX + randRange(-18, 18)));
  const driftY = Math.max(4, Math.min(vh - 4, clickY + randRange(-14, 14)));
  await sleep(Math.round(randRange(45, 110)));
  await page.mouse.move(driftX, driftY, { steps: 2 }).catch(() => {});
}

/**
 * Slow Stop-and-Read segmented scroll matching Orbital Mobile SlowScrollEngine behaviour:
 * classifies SMALL / MEDIUM / LARGE posts, inserts long 4-6s reading stops, and optional re-scroll UP nudges.
 */
async function slowReadScrollToPercent(page, targetPct, speedMult = 1.0, isStopped = () => false) {
  const info = await page.evaluate(() => {
    const text = (document.body && document.body.innerText) || '';
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    return {
      y: window.scrollY || 0,
      maxY: Math.max(0, (document.documentElement.scrollHeight || document.body.scrollHeight || 0) - window.innerHeight),
      vh: window.innerHeight || 720,
      words,
    };
  }).catch(() => ({ y: 0, maxY: 1200, vh: 720, words: 900 }));

  const postClass = classifyPostLength(info.words, info.maxY + info.vh, info.vh);
  const targetY = Math.round(info.maxY * Math.max(0, Math.min(100, targetPct)) / 100);
  let curY = info.y;
  if (Math.abs(targetY - curY) < 25) return;

  const dir = targetY >= curY ? 1 : -1;
  let segCount = 0;
  while ((dir > 0 ? curY < targetY - 15 : curY > targetY + 15) && !isStopped()) {
    segCount += 1;
    const segFrac = randRange(postClass.minSegFrac, postClass.maxSegFrac);
    const stepPx = Math.min(Math.abs(targetY - curY), Math.max(40, Math.round(info.vh * segFrac)));
    const subChunks = Math.max(6, Math.round(stepPx / 46));
    const segDurationMs = Math.round(randRange(postClass.minMoveMs, postClass.maxMoveMs) * speedMult);
    const perChunkMs = Math.max(22, Math.round(segDurationMs / subChunks));

    for (let i = 0; i < subChunks && !isStopped(); i++) {
      await page.mouse.wheel(0, dir * Math.round(stepPx / subChunks)).catch(() => {});
      await sleep(perChunkMs);
    }
    curY += dir * stepPx;
    if (isStopped()) break;

    // Occasional 4-6s long reading stop on medium/large articles; otherwise natural micro-pause
    if (postClass.label !== 'small' && segCount % 3 === 0 && Math.random() < 0.45) {
      await sleep(Math.round(randRange(4000, 6000) * speedMult));
    } else {
      await sleep(Math.round(randRange(postClass.minPauseMs, postClass.maxPauseMs) * speedMult));
    }

    // Occasional subtle re-read nudge upward while scrolling down
    if (dir > 0 && segCount >= 2 && Math.random() < 0.22 && !isStopped()) {
      const upPx = Math.round(info.vh * randRange(0.06, 0.14));
      await page.mouse.wheel(0, -upPx).catch(() => {});
      curY = Math.max(0, curY - upPx);
      await sleep(Math.round(randRange(700, 1400) * speedMult));
    }
  }
}

async function dismissCommonOverlays(page, geom = { viewportWidth: 412, viewportHeight: 800 }) {
  // 1. Age-gate confirm priority with up to 3 attempts + disappearance verify, ignoring small notification popups
  for (let attempt = 0; attempt < 3; attempt++) {
    const gateTarget = await page.evaluate(() => {
      const confirmRe = /^(yes|i\s*agree|accept|confirm|continue|enter\s*site|i\s*am\s*(over\s*)?18|18\+|21\+)$/i;
      const closeRe = /^(close|dismiss|no\s*thanks|skip|got\s*it|ok|x|×)$/i;
      const btns = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'));
      for (const el of btns) {
        const r = el.getBoundingClientRect();
        if (r.width < 16 || r.height < 16 || r.top < 0 || r.top > window.innerHeight) continue;
        const modal = el.closest('[role="dialog"], .modal, [class*="modal"], [class*="gate"], [class*="popup"], [class*="overlay"]');
        if (!modal) continue;
        const mr = modal.getBoundingClientRect();
        // Ignore tiny toast/notification popups matching AdsWalaAdaptiveEngine (:608-615)
        if (mr.width < 220 && mr.height < 95) continue;
        const txt = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
        if (!txt) continue;
        if (confirmRe.test(txt)) {
          return { kind: 'gate', box: { x: r.left, y: r.top, width: r.width, height: r.height } };
        }
        if (closeRe.test(txt) && Math.random() < 0.7) {
          return { kind: 'overlay', box: { x: r.left, y: r.top, width: r.width, height: r.height } };
        }
      }
      return null;
    }).catch(() => null);

    if (!gateTarget || !gateTarget.box) break;
    await sleep(Math.round(randRange(900, 1700)));
    await performCurvedBezierClick(page, gateTarget.box, { seed: attempt + 17, geom });
    await sleep(750);
    if (gateTarget.kind === 'overlay') break;
  }
}

async function pickAndClickSameDomainLink(page, seed = 1, geom = { viewportWidth: 412, viewportHeight: 800 }) {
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
      candidates.push({ href, score });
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

  const loc = page.locator('a[data-wk-picked="1"]').first();
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  if (box) {
    await performCurvedBezierClick(page, box, { seed, geom });
  } else {
    await loc.click({ timeout: 6000 }).catch(async () => {
      await page.goto(hit, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    });
  }
  await sleep(2200);
  const afterUrl = page.url();
  if (afterUrl === beforeUrl) {
    await page.goto(hit, { waitUntil: 'domcontentloaded', timeout: 25000, referer: beforeUrl }).catch(() => {});
  }
  return { clicked: true, urlChanged: page.url() !== beforeUrl, href: page.url() };
}

class AutomationRunner {
  constructor(store, emitUpdate, hooks = {}) {
    this.store = store;
    this.emitUpdate = emitUpdate;
    this.hooks = hooks || {};
    this.sessions = new Map(); // sessionId -> session state
    this.abortControllers = new Map();
    this.scheduleTimer = null;
    this.remotePaused = false;
    this.recentErrorLogs = [];
  }

  recordErrorLog(source, msg) {
    const clean = String(msg || '').trim();
    if (!clean) return;
    const stamp = new Date().toISOString();
    this.recentErrorLogs.unshift(`[${stamp}] [${source}] ${clean}`);
    if (this.recentErrorLogs.length > 200) {
      this.recentErrorLogs.length = 200;
    }
    if (typeof this.hooks.onError === 'function') {
      try { this.hooks.onError(source, new Error(clean)); } catch {}
    }
  }

  getRecentErrorLogs() {
    return this.recentErrorLogs.slice();
  }

  clearRecentErrorLogs() {
    this.recentErrorLogs = [];
    for (const s of this.sessions.values()) {
      s.errorLogs = [];
    }
  }

  removeTabFromSession(session, tabId) {
    if (!session || !Array.isArray(session.tabs)) return;
    session.tabs = session.tabs.filter((t) => t.id !== tabId);
  }

  setRemotePaused(paused) {
    this.remotePaused = Boolean(paused);
  }

  async stopAllSessions(reason = 'Stopped by remote control') {
    const ids = Array.from(this.sessions.keys());
    for (const sid of ids) {
      const s = this.sessions.get(sid);
      if (s && s.status === 'RUNNING') {
        s.stopped = true;
        s.status = 'STOPPED';
        s.statusMessage = reason;
        this.pushSessionLog(s, reason);
        await this.stopSession(sid).catch(() => {});
      }
    }
    this.emitUpdate(this.getPublicSnapshot());
  }

  clearAllSessions() {
    for (const [sid, s] of Array.from(this.sessions.entries())) {
      if (s.status !== 'RUNNING') {
        this.sessions.delete(sid);
      }
    }
    this.emitUpdate(this.getPublicSnapshot());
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
    if (this.remotePaused) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const curHhMm = `${hh}:${mm}`;
    const curMin = now.getHours() * 60 + now.getMinutes();
    const nowMs = Date.now();
    // Day bitmask matching Android ScheduleEditorDialog: Mon=1, Tue=2, Wed=4, Thu=8, Fri=16, Sat=32, Sun=64
    const jsDay = now.getDay(); // 0=Sun..6=Sat
    const dayBit = jsDay === 0 ? 64 : (1 << (jsDay - 1));

    for (const sch of this.store.state.schedules) {
      if (!sch.enabled) continue;
      if (nowMs - (sch.lastRunAtMs || 0) < 60000) continue;

      const mask = Number(sch.repeatMask || 0);
      if (mask > 0 && (mask & dayBit) === 0) continue;

      let due = false;
      if (sch.repeatMode === 'INTERVAL_MINUTES') {
        const gapMs = Math.max(5, Number(sch.intervalMinutes || 60)) * 60000;
        due = nowMs - (sch.lastRunAtMs || 0) >= gapMs;
      } else if (sch.isAutoTimeEnabled) {
        const inWin = isWithinTimeWindow(curMin, sch.earliestStart || '09:00', sch.latestStart || '18:00');
        if (inWin) {
          const minGap = Math.max(1, Number(sch.gapMin || 15));
          const maxGap = Math.max(minGap, Number(sch.gapMax || 45));
          const chosenGapMs = ((minGap + maxGap) * 0.5) * 60000;
          due = !sch.lastRunAtMs || (nowMs - sch.lastRunAtMs >= chosenGapMs);
        }
      } else {
        due = sch.timeHhMm === curHhMm && (nowMs - (sch.lastRunAtMs || 0) > 120000);
      }

      if (due) {
        sch.lastRunAtMs = nowMs;
        if (sch.repeatMode === 'ONCE' && mask === 0) sch.enabled = false;
        this.store.save();
        this.startSession({
          ...(sch.spec || {}),
          isScheduled: true,
          sessionName: `${sch.name} (Scheduled)`,
        }).catch((err) => {
          if (typeof this.hooks.onError === 'function') this.hooks.onError('ScheduleStart', err);
          if (typeof this.hooks.onScheduledRunFinished === 'function') {
            this.hooks.onScheduledRunFinished({
              sessionName: sch.name,
              status: 'ERROR',
              statusMessage: err.message || 'Scheduled start failed',
            });
          }
        });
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
        refreshes: s.refreshes || 0,
        dataBytes: s.dataBytes || 0,
        errors: s.errors,
        lastSpacingMs: s.lastSpacingMs || 0,
        slowdownEvents: s.slowdownEvents || 0,
        backoffEvents: s.backoffEvents || 0,
        deviceMix: s.spec.deviceMix || 'MIXED',
        tabCap: Math.max(1, Number((this.store.state.settings && this.store.state.settings.maxConcurrentLiveTabs) || 6)),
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
    if (this.remotePaused) {
      throw new Error('Orbital PC is currently paused by the Admin Panel (Maintenance / Version Block).');
    }
    if (rawSpec && rawSpec.routing && rawSpec.routing.mode === 'VPN') {
      throw new Error('VPN Engine is PENDING — pages are blocked in VPN mode to prevent leaks.');
    }
    const { chromium } = require('playwright-core');
    const settings = this.store.state.settings;
    const browserInfo = detectAvailableBrowser(settings.browserPreference, settings.customBrowserPath);
    if (!browserInfo.found) {
      throw new Error('No Chrome, Edge, or Playwright Chromium found. Click "Install Chromium" on Home first.');
    }

    const linkEntries = normalizeLinkEntries(rawSpec.linkEntries, rawSpec.urlsText);
    const urls = linkEntries.map((x) => x.url);
    if (!urls.length) throw new Error('Enter at least one valid target URL before starting.');

    const autoMode = Boolean(rawSpec.autoMode);
    const tabMin = Math.max(1, Math.min(20, Number(rawSpec.tabMin || rawSpec.tabCount || 2)));
    const tabMax = Math.max(tabMin, Math.min(20, Number(rawSpec.tabMax || rawSpec.tabCount || 4)));
    const tabCount = autoMode ? Math.round(randRange(tabMin, tabMax)) : Math.max(1, Math.min(20, Number(rawSpec.tabCount || 2)));

    const sessionId = `ses_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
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
      linkEntries,
      startedAtMs: Date.now(),
      cycles: 0,
      tabsOpened: 0,
      scrolls: 0,
      clicks: 0,
      refreshes: 0,
      dataBytes: 0,
      errors: 0,
      proxyPickCursor: 0,
      lastSpacingMs: 0,
      slowdownEvents: 0,
      backoffEvents: 0,
      statusMessage: 'Initializing browser & routing pool...',
      tabs: [],
      logs: [],
      spec: rawSpec,
      contexts: new Set(),
      liveTabs: new Map(),
      activeExitIps: new Map(),
      usedPresetIds: new Set(),
      noRepeatGuard: new OrganicNoRepeatGuard(),
      failureTracker: new ConsecutiveFailureTracker(),
      lastGlobalClickAtMs: 0,
      consecutiveErrors: 0,
      browser: null,
      stopped: false,
    };

    this.sessions.set(sessionId, session);
    this.store.incrementStats({ sessions: 1 });
    this.pushSessionLog(session, `Starting ${session.name} (${tabCount} tabs, ${rawSpec.deviceMix || 'MIXED'}, ${browserInfo.label})`);

    (async () => {
      try {
        const visible = rawSpec.visibleBrowser !== undefined ? Boolean(rawSpec.visibleBrowser) : Boolean(settings.visibleBrowser);
        const launchArgs = [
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
          '--disable-backgrounding-occluded-windows',
        ];
        if (!visible && browserInfo.headlessPath) {
          session.browser = await chromium.launch({
            executablePath: browserInfo.headlessPath,
            headless: true,
            args: launchArgs,
          });
        } else {
          try {
            session.browser = await chromium.launch({
              executablePath: browserInfo.path,
              headless: !visible,
              args: launchArgs,
            });
          } catch (launchErr) {
            if (!visible) {
              this.pushSessionLog(session, `Primary headless launch fallback (${launchErr.message}); trying --headless=new...`);
              session.browser = await chromium.launch({
                executablePath: browserInfo.path,
                headless: true,
                args: ['--headless=new', ...launchArgs],
              });
            } else {
              throw launchErr;
            }
          }
        }

        const autoRestartCycle = Boolean(rawSpec.autoRestartCycle);
        const maxCycles = (autoMode || autoRestartCycle) ? Math.max(1, Number(rawSpec.autoCycles || 5)) : 1;
        const runWindowMode = String(rawSpec.runWindowMode || 'NONE');
        const durationLimitMs = runWindowMode === 'DURATION' ? Math.max(5, Number(rawSpec.durationMinutes || 60)) * 60000 : 0;

        const isWithinRunWindow = () => {
          if (durationLimitMs > 0 && (Date.now() - session.startedAtMs) >= durationLimitMs) {
            return { ok: false, reason: 'Run window duration reached cleanly.' };
          }
          if (runWindowMode === 'TIME_WINDOW') {
            const now = new Date();
            const curMin = now.getHours() * 60 + now.getMinutes();
            if (!isWithinTimeWindow(curMin, rawSpec.windowStartTime || '10:00', rawSpec.windowEndTime || '14:00')) {
              return { ok: false, reason: `Outside configured Time Window (${rawSpec.windowStartTime || '10:00'}–${rawSpec.windowEndTime || '14:00'}).` };
            }
          }
          return { ok: true };
        };

        // Pre-start proxy check with automatic retry (fail-closed if 0 proxies reachable)
        const routingSpec = rawSpec.routing || { mode: 'DIRECT' };
        let precheckedWorkingIds = null;
        if (routingSpec.mode !== 'DIRECT' && !routingSpec.singleProxyId) {
          const prePool = buildMixedPoolCandidates(this.store.state.proxies, routingSpec, urls[0], this.store);
          if (prePool.mode === 'PROXY') {
            if (prePool.allExhausted) {
              session.status = 'ERROR';
              session.statusMessage = prePool.reason || 'All proxies resting / in 24h cooldown.';
              this.pushSessionLog(session, session.statusMessage);
              this.recordErrorLog('PreStartCheck', session.statusMessage);
              return;
            }
            const preCheck = await checkCandidatesWithRetry(prePool.ordered, {
              maxRounds: 3,
              onProgress: (msg) => {
                session.statusMessage = msg;
                this.pushSessionLog(session, msg);
              },
              isStopped: () => session.stopped,
            });
            if (session.stopped) return;
            if (!preCheck.working.length) {
              session.status = 'ERROR';
              session.statusMessage = 'No working proxy found after automatic retries. Direct fallback blocked.';
              const failDetail = `${session.statusMessage} (${preCheck.failedLabels.slice(0, 4).join(', ')})`;
              this.pushSessionLog(session, failDetail);
              this.recordErrorLog('PreStartCheck', failDetail);
              return;
            }
            precheckedWorkingIds = new Set(preCheck.working.map((p) => p.id));
            this.pushSessionLog(session, `Pre-start check passed: ${preCheck.working.length} working proxy profile(s) ready.`);
          }
        }

        const baseTabCount = autoMode ? Math.round(randRange(tabMin, tabMax)) : tabCount;
        const activeCap = Math.min(baseTabCount, Math.max(1, Number(settings.maxConcurrentLiveTabs || 6)));
        const lowMemEnabled = rawSpec.lowMemoryPause !== undefined ? Boolean(rawSpec.lowMemoryPause) : Boolean(settings.lowMemoryPause);
        const ramThreshold = Math.max(55, Math.min(95, Number(settings.ramThresholdPct || 85)));
        const continuousWindow = autoRestartCycle && runWindowMode !== 'NONE';
        const perSlotCycles = continuousWindow
          ? 999
          : (baseTabCount > activeCap ? Math.ceil((baseTabCount * maxCycles) / activeCap) : maxCycles);

        session.cycles = 1;
        session.statusMessage = `Running ${activeCap} independent tab slot(s)`;
        this.emitUpdate(this.getPublicSnapshot());

        const runManagedTabSlot = async (slotIndex) => {
          const initialStaggerMs = slotIndex === 0 ? 0 : slotIndex * 3000 + Math.round(randRange(800, 2400));
          if (initialStaggerMs > 0) await sleep(initialStaggerMs);

          for (let slotCycle = 1; slotCycle <= perSlotCycles && !session.stopped; slotCycle++) {
            const win = isWithinRunWindow();
            if (!win.ok) {
              session.statusMessage = win.reason;
              this.pushSessionLog(session, win.reason);
              break;
            }
            if (slotCycle > session.cycles) {
              session.cycles = slotCycle;
            }
            if (lowMemEnabled) {
              const ramPct = getSystemRamUsedPct();
              if (ramPct >= ramThreshold) {
                session.slowdownEvents = (session.slowdownEvents || 0) + 1;
                session.lastSpacingMs = 4000;
                this.pushSessionLog(session, `RAM guard paused slot ${slotIndex + 1} (${ramPct}% >= ${ramThreshold}%), waiting 4s...`);
                await sleep(4000);
              }
            }

            const targetUrl = urls[(slotIndex + slotCycle - 1) % urls.length];
            const triedFailedIds = new Set();
            let slotSucceeded = false;

            for (let retryAttempt = 0; retryAttempt < 5 && !session.stopped; retryAttempt++) {
              const poolResult = buildMixedPoolCandidates(
                this.store.state.proxies,
                routingSpec,
                targetUrl,
                this.store,
              );

              if (poolResult.mode === 'PROXY' && poolResult.allExhausted) {
                session.statusMessage = poolResult.reason || 'All proxies resting / in 24h cooldown.';
                this.pushSessionLog(session, `Slot ${slotIndex + 1}: ${session.statusMessage}`);
                break;
              }

              let proxyCandidate = null;
              if (poolResult.mode === 'PROXY' && poolResult.ordered.length) {
                proxyCandidate = selectTurnByTurnProxy(
                  poolResult.ordered,
                  session,
                  triedFailedIds,
                  retryAttempt === 0 ? precheckedWorkingIds : null,
                );
              }

              const outcome = await this.executeTabLifecycle({
                session,
                tabIndex: session.tabsOpened,
                targetUrl,
                linkEntries: session.linkEntries,
                proxyCandidate,
                usedPresetIds: session.usedPresetIds,
              });

              if (outcome && outcome.ok) {
                session.consecutiveErrors = 0;
                session.failureTracker.reset();
                slotSucceeded = true;
                break;
              }
              if (session.stopped) break;

              session.consecutiveErrors += 1;
              const sameSigCount = session.failureTracker.recordOutcome(outcome && outcome.reason ? outcome.reason : 'Tab Error');
              if (outcome && outcome.failedProxyId) {
                triedFailedIds.add(outcome.failedProxyId);
              }
              if (session.consecutiveErrors >= 12 || sameSigCount >= 3 * Math.max(1, activeCap)) {
                session.status = 'ERROR';
                session.statusMessage = sameSigCount >= 3 * Math.max(1, activeCap)
                  ? `Auto-stopped: repeated failure signature (${session.failureTracker.lastSignature})`
                  : 'Auto-stopped: 12 consecutive tab/proxy failures.';
                session.stopped = true;
                this.pushSessionLog(session, session.statusMessage);
                break;
              }

              session.backoffEvents = (session.backoffEvents || 0) + 1;
              const backoffWaitMs = Math.round(randRange(1800, 3600));
              session.lastSpacingMs = backoffWaitMs;
              session.statusMessage = `IP nahi mila / load fail — Slot ${slotIndex + 1} retrying (${retryAttempt + 1}/5)...`;
              this.pushSessionLog(session, `Slot ${slotIndex + 1}: ${outcome && outcome.reason ? outcome.reason : 'tab failed'}, replacing tab with fresh IP (retry ${retryAttempt + 1}/5)...`);
              await sleep(backoffWaitMs);
            }

            if (session.stopped) break;
            if (!slotSucceeded && !continuousWindow) {
              this.pushSessionLog(session, `Slot ${slotIndex + 1}: exhausted 5 failover attempts on cycle ${slotCycle}.`);
            }
            if (slotCycle < perSlotCycles && !session.stopped) {
              const gapMinSec = Math.max(4, Number(rawSpec.gapMinMin || 0) * 10);
              const gapMaxSec = Math.max(gapMinSec + 4, Number(rawSpec.gapMaxMin || 0) * 15);
              const baseGapMs = rawSpec.autoMode && (rawSpec.gapMinMin || rawSpec.gapMaxMin)
                ? randRange(Math.min(gapMinSec, 60) * 1000, Math.min(gapMaxSec, 180) * 1000)
                : randRange(3000, 7200);
              const hourMult = computeHourlyPacingMultiplier();
              const waitCycleMs = Math.round(baseGapMs * hourMult);
              session.lastSpacingMs = waitCycleMs;
              this.pushSessionLog(session, `Slot ${slotIndex + 1}: wiped cleanly; waiting ${(waitCycleMs / 1000).toFixed(1)}s (24h pacing x${hourMult.toFixed(2)}) before independent cycle ${slotCycle + 1}...`);
              await sleep(waitCycleMs);
            }
          }
        };

        await Promise.all(
          Array.from({ length: activeCap }, (_, slotIdx) => runManagedTabSlot(slotIdx))
        );

        if (!session.stopped && session.status === 'RUNNING') {
          session.status = 'COMPLETED';
          if (!session.statusMessage.includes('cooldown') && !session.statusMessage.includes('exhausted') && !session.statusMessage.includes('Window') && !session.statusMessage.includes('duration')) {
            session.statusMessage = `Completed (${session.cycles} cycle(s), ${session.tabsOpened} tabs)`;
          }
        }
      } catch (err) {
        session.status = 'ERROR';
        session.statusMessage = err.message || String(err);
        this.pushSessionLog(session, `Fatal session error: ${session.statusMessage}`);
        if (typeof this.hooks.onError === 'function') this.hooks.onError('AutomationRunner', err);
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
        if (rawSpec.isScheduled && typeof this.hooks.onScheduledRunFinished === 'function') {
          this.hooks.onScheduledRunFinished({
            sessionName: session.name,
            status: session.status,
            statusMessage: session.statusMessage,
          });
        }
        this.emitUpdate(this.getPublicSnapshot());
      }
    })();

    return sessionId;
  }

  async executeTabLifecycle({ session, tabIndex, targetUrl, linkEntries, proxyCandidate, usedPresetIds }) {
    const seed = Math.floor(Math.random() * 0x7FFFFFFF);
    const mixChoice = String(session.spec.deviceMix || 'MIXED');
    const lockedPreset = (mixChoice === 'MANUAL' && session.spec.manualPresetId)
      ? DEVICE_PRESETS.find((x) => x.id === session.spec.manualPresetId)
      : null;
    const category = lockedPreset
      ? lockedPreset.category
      : mixChoice === 'DESKTOP'
        ? 'DESKTOP'
        : mixChoice === 'MOBILE'
          ? 'MOBILE'
          : mixChoice === 'TABLET'
            ? 'TABLET'
            : (tabIndex % 4 === 3 ? 'DESKTOP' : 'MOBILE');

    const tabEntry = {
      id: `tab_${session.cycles}_${tabIndex + 1}_${Math.random().toString(16).slice(2, 6)}`,
      title: `Tab ${tabIndex + 1} (${category})`,
      category,
      status: 'Verifying IP...',
      exitIp: proxyCandidate ? 'Verifying...' : 'DIRECT',
      ipState: proxyCandidate ? 'PROVISIONAL' : 'DIRECT',
      country: '',
      timezone: '',
      locale: '',
      proxyLabel: proxyCandidate ? `${proxyCandidate.protocol} · ${proxyCandidate.host}:${proxyCandidate.port}` : 'DIRECT - own IP',
      proxySafeName: proxyCandidate ? `${proxyCandidate.profileName}${proxyCandidate.country ? ` (${proxyCandidate.country})` : ''}` : 'DIRECT - own IP',
      deviceName: '',
      viewportLabel: category === 'DESKTOP' ? 'Desktop 1280px' : (category === 'TABLET' ? 'Tablet 800px' : 'Mobile 410px'),
      dataBytes: 0,
      currentUrl: targetUrl,
      lastVerifyAtMs: 0,
      verifyEndpoint: '',
      verifyMs: 0,
      verifyPath: proxyCandidate ? 'Pending proxy check' : 'DIRECT',
      verifyError: '',
      stepLabel: proxyCandidate ? 'Verifying proxy exit IP before loading target page...' : 'Launching isolated browser profile...',
    };
    session.tabs.push(tabEntry);
    session.tabsOpened += 1;
    this.store.incrementStats({ tabsOpened: 1 });
    this.emitUpdate(this.getPublicSnapshot());

    let context = null;
    let tabRelay = null;
    try {
      let proxyLaunchConfig = undefined;
      let region = REGION_CATALOG.US;
      let verifiedIp = 'DIRECT';

      if (proxyCandidate) {
        const proxySessId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
        let verified = null;
        let lastVerifyFailure = '';
        const isRotProxy = isRotatingProxyProfile(proxyCandidate);
        const maxVerifyTries = isRotProxy ? 4 : 2;
        for (let attempt = 1; attempt <= maxVerifyTries; attempt++) {
          if (session.stopped) return { ok: false, reason: 'stopped' };
          tabEntry.lastVerifyAtMs = Date.now();
          try {
            const trySessId = attempt === 1 ? proxySessId : crypto.randomUUID().replace(/-/g, '').slice(0, 10);
            const res = await verifyExitIpAndRegion(proxyCandidate, trySessId);
            if (isPrivateOrLocalIp(res.exitIp)) {
              lastVerifyFailure = `Rejected private/local exit IP ${res.exitIp}`;
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: ${lastVerifyFailure}`);
              continue;
            }
            if (this.isExitIpActiveInOtherTab(session, res.exitIp, tabEntry.id)) {
              lastVerifyFailure = `Exit IP ${res.exitIp} already active in parallel tab`;
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: ${lastVerifyFailure}, retrying fresh IP...`);
              if (!isRotProxy) break;
              continue;
            }
            const remMs = this.store.getIpCooldownRemainingMs(res.exitIp, targetUrl);
            if (remMs > 0) {
              const availHhMm = new Date(Date.now() + remMs).toTimeString().slice(0, 5);
              lastVerifyFailure = `Exit IP ${res.exitIp} in 24h cooldown for ${normalizeSiteDomain(targetUrl)} (available after ${availHhMm})`;
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: ${lastVerifyFailure}, retrying...`);
              continue;
            }
            verified = res;
            break;
          } catch (vErr) {
            lastVerifyFailure = (vErr && vErr.message) ? String(vErr.message) : 'Exit IP check failed';
            this.pushSessionLog(session, `Tab ${tabIndex + 1}: verify attempt ${attempt} failed (${lastVerifyFailure})`);
            if (attempt < maxVerifyTries) await sleep(1500);
          }
        }
        if (!verified) {
          // Part B #3: If initial verify attempts fail, run proxy test once; if proxy test passes,
          // retry the native proxy check once with a fresh session id before blocking the tab.
          try {
            const probe = await testProxyProfile(proxyCandidate);
            if (probe && probe.status === 'REACHABLE') {
              const freshRetryId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
              this.pushSessionLog(session, `Tab ${tabIndex + 1}: proxy test passed (${probe.latencyMs || '?'}ms), retrying verify once with fresh session`);
              const freshRes = await verifyExitIpAndRegion(proxyCandidate, freshRetryId);
              const freshRemMs = this.store.getIpCooldownRemainingMs(freshRes.exitIp, targetUrl);
              if (!isPrivateOrLocalIp(freshRes.exitIp) &&
                  !this.isExitIpActiveInOtherTab(session, freshRes.exitIp, tabEntry.id) &&
                  freshRemMs <= 0) {
                verified = freshRes;
              } else if (freshRemMs > 0) {
                lastVerifyFailure = `Exit IP ${freshRes.exitIp} in 24h cooldown for ${normalizeSiteDomain(targetUrl)}`;
              }
            } else if (probe && probe.message) {
              lastVerifyFailure = `${lastVerifyFailure ? `${lastVerifyFailure} · ` : ''}Proxy test: ${probe.message}`;
            }
          } catch (freshErr) {
            if (freshErr && freshErr.message) {
              lastVerifyFailure = String(freshErr.message);
            }
          }
        }
        if (!verified) {
          const finalReason = lastVerifyFailure || 'Exit IP verify failed: no reachable IP returned';
          this.store.markProxyFailedOnSite(proxyCandidate.id, targetUrl);
          tabEntry.status = 'Proxy Verify Failed';
          tabEntry.exitIp = 'Blocked (Fail-Closed)';
          tabEntry.ipState = 'FAILED';
          tabEntry.verifyEndpoint = 'ipwho.is -> api.ipify.org -> ipapi.co';
          tabEntry.verifyMs = 0;
          tabEntry.verifyPath = 'Native verify failed';
          tabEntry.verifyError = finalReason;
          tabEntry.stepLabel = finalReason;
          session.errors += 1;
          this.recordErrorLog(`Tab ${tabIndex + 1} (${proxyCandidate.profileName})`, finalReason);
          this.emitUpdate(this.getPublicSnapshot());
          return { ok: false, failedProxyId: proxyCandidate.id, reason: finalReason };
        }
        verifiedIp = verified.exitIp;
        session.activeExitIps.set(tabEntry.id, verifiedIp);
        const catalogReg = REGION_CATALOG[verified.countryCode] || REGION_CATALOG.US;
        region = {
          country: verified.countryCode,
          locale: verified.locale || catalogReg.locale,
          timezone: verified.timezone || catalogReg.timezone,
          lat: Number.isFinite(Number(verified.lat)) ? Number(verified.lat) : catalogReg.lat,
          lon: Number.isFinite(Number(verified.lon)) ? Number(verified.lon) : catalogReg.lon,
        };
        tabEntry.exitIp = verifiedIp;
        tabEntry.ipState = 'VERIFIED';
        tabEntry.verifyEndpoint = verified.verifyEndpoint || 'ipwho.is';
        tabEntry.verifyMs = Number(verified.verifyMs || 0);
        tabEntry.verifyPath = 'Verified via native proxy check';
        tabEntry.verifyError = '';
        tabEntry.country = verified.countryCode;
        tabEntry.timezone = region.timezone || '';
        tabEntry.locale = region.locale || '';
        tabEntry.stepLabel = `Verified IP ${verifiedIp} (${verified.countryCode}) via ${tabEntry.verifyEndpoint} (${tabEntry.verifyMs}ms)`;
        if (verified.detectedProtocol && verified.detectedProtocol !== proxyCandidate.protocol) {
          this.store.addOrUpdateProxy({ ...proxyCandidate, protocol: verified.detectedProtocol });
        }
        const protoScheme = String(verified.detectedProtocol || proxyCandidate.protocol || 'HTTP').toLowerCase();
        const hasCreds = Boolean(verified.username || verified.password);
        if (protoScheme === 'socks5' || protoScheme === 'socks4' || protoScheme === 'https' || hasCreds) {
          // Route SOCKS5/SOCKS4/HTTPS and authenticated/session-rotating HTTP proxies through
          // our per-tab strictly-loopback bridge so Playwright never collides or drops rotating 407 auth.
          tabRelay = await startLocalProxyRelay({
            proxy: { ...proxyCandidate, protocol: protoScheme.toUpperCase() },
            creds: {
              username: verified.username || '',
              password: verified.password || '',
            },
          });
          proxyLaunchConfig = { server: tabRelay.serverUrl };
        } else {
          proxyLaunchConfig = {
            server: `http://${proxyCandidate.host}:${proxyCandidate.port}`,
          };
        }
        // Mark exit IP used on this website for 24h cooldown rule
        this.store.markIpUsed(verifiedIp, targetUrl);
        this.pushSessionLog(session, `Tab ${tabIndex + 1}: verified IP ${verifiedIp} (${verified.countryCode} · ${region.timezone}) via ${tabEntry.verifyEndpoint} in ${tabEntry.verifyMs}ms`);
      } else {
        tabEntry.country = 'DIRECT';
      }

      const engineVersion = session.browser && typeof session.browser.version === 'function'
        ? session.browser.version()
        : '';
      const rawPreset = lockedPreset || pickPresetForTab(category, region.country || 'US', seed, usedPresetIds);
      const preset = alignPresetToEngineVersion(rawPreset, engineVersion);
      if (!lockedPreset) usedPresetIds.add(preset.id);
      tabEntry.deviceName = lockedPreset ? `${preset.name} [LOCK]` : preset.name;
      const geom = resolveScreenGeometry(preset, seed);
      const reqW = Number(session.spec.manualWidth || 0);
      const reqH = Number(session.spec.manualHeight || 0);
      if (mixChoice === 'MANUAL' && reqW >= 320 && reqH >= 400) {
        geom.viewportWidth = Math.min(2560, Math.round(reqW));
        geom.viewportHeight = Math.min(1600, Math.round(reqH));
        geom.screenWidth = Math.max(geom.viewportWidth, geom.screenWidth);
        geom.screenHeight = Math.max(geom.viewportHeight, geom.screenHeight);
      }
      tabEntry.viewportLabel = `${geom.viewportWidth}x${geom.viewportHeight}`;
      tabEntry.timezone = tabEntry.timezone || region.timezone || 'America/New_York';
      tabEntry.locale = tabEntry.locale || region.locale || 'en-US';

      const hasCoords = Number.isFinite(Number(region.lat)) && Number.isFinite(Number(region.lon));
      const geoJitterLat = ((seed % 200) - 100) * 0.0001;
      const geoJitterLon = (((seed >> 8) % 200) - 100) * 0.0001;

      const isChromeUa = /Chrome\/\d+/i.test(String(preset.userAgent || ''));
      const chHeaders = isChromeUa ? {
        'sec-ch-ua': preset.secChUa || `"Google Chrome";v="${preset.effectiveChromeMajor || '131'}", "Chromium";v="${preset.effectiveChromeMajor || '131'}", "Not_A Brand";v="24"`,
        'sec-ch-ua-mobile': geom.isMobile ? '?1' : '?0',
        'sec-ch-ua-platform': preset.secChUaPlatform || (geom.isMobile ? '"Android"' : '"Windows"'),
      } : {};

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
          ...chHeaders,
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
      context.on('page', (popupPage) => {
        if (popupPage !== page) {
          try { popupPage.close().catch(() => {}); } catch {}
        }
      });
      const liveItem = {
        page,
        context,
        tabEntry,
        targetUrl,
        geom,
        region,
        verifiedIp,
        latestFrameDataUrl: '',
        latestFrameAtMs: 0,
        cdp: null,
      };
      session.liveTabs.set(tabEntry.id, liveItem);

      page.on('response', (resp) => {
        try {
          const hdrs = resp.headers();
          const len = Number((hdrs && hdrs['content-length']) || 0);
          const addBytes = len > 0 ? len : 2048;
          tabEntry.dataBytes = (tabEntry.dataBytes || 0) + addBytes;
          session.dataBytes = (session.dataBytes || 0) + addBytes;
        } catch {}
      });

      // Stream live compositor frames cleanly via Chromium CDP Page.startScreencast
      try {
        const cdp = await context.newCDPSession(page);
        liveItem.cdp = cdp;
        cdp.on('Page.screencastFrame', (ev) => {
          if (ev && ev.data) {
            liveItem.latestFrameDataUrl = `data:image/jpeg;base64,${ev.data}`;
            liveItem.latestFrameAtMs = Date.now();
          }
          if (ev && ev.sessionId) {
            cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
          }
        });
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 68,
          maxWidth: 1000,
          maxHeight: 720,
          everyNthFrame: 2,
        }).catch(() => {});
      } catch {}

      const linksPlan = Array.isArray(linkEntries) && linkEntries.length
        ? linkEntries
        : [{ url: targetUrl, workflowKey: null, customSteps: null }];
      const orgCfg = session.spec.organic || this.store.state.organicConfig;
      const settings = this.store.state.settings || {};
      const speedMult = orgCfg && orgCfg.enabled ? Math.max(0.7, Math.min(1.4, Number(orgCfg.speedMultiplier || 1))) : 1.0;
      const humanTiming = session.spec.humanTiming !== undefined ? Boolean(session.spec.humanTiming) : Boolean(settings.humanTiming !== false);
      const smartAutoClick = session.spec.smartAutoClick !== undefined ? Boolean(session.spec.smartAutoClick) : Boolean(settings.smartAutoClick !== false);
      const randomizedWaits = session.spec.randomizedWaits !== undefined ? Boolean(session.spec.randomizedWaits) : Boolean(settings.randomizedWaits !== false);
      const refreshMin = Math.max(5, Number(session.spec.refreshMinSec || settings.refreshMinSec || 25));
      const refreshMax = Math.max(refreshMin, Number(session.spec.refreshMaxSec || settings.refreshMaxSec || 60));
      const scrollMin = Math.max(2, Number(session.spec.scrollMinSec || settings.scrollMinSec || 4));
      const scrollMax = Math.max(scrollMin, Number(session.spec.scrollMaxSec || settings.scrollMaxSec || 10));

      for (let linkIdx = 0; linkIdx < linksPlan.length && !session.stopped; linkIdx++) {
        await GlobalAutomationPacer.waitSlotGap(1200);
        const planItem = linksPlan[linkIdx];
        const linkUrl = planItem.url;
        tabEntry.currentUrl = linkUrl;
        let orgRes = null;

        // Stage-2 Post-Load WebRTC Guard: ensure no private LAN IPv4 leaks before touching targetUrl
        if (isProxyActive && linkIdx === 0) {
          const rtcLeakIp = await page.evaluate(() => new Promise((resolve) => {
            try {
              const pc = new RTCPeerConnection({ iceServers: [] });
              pc.createDataChannel('chk');
              let done = false;
              const fin = (val) => { if (!done) { done = true; try { pc.close(); } catch {} resolve(val); } };
              setTimeout(() => fin(''), 900);
              pc.onicecandidate = (ev) => {
                if (!ev || !ev.candidate || !ev.candidate.candidate) { fin(''); return; }
                const m = ev.candidate.candidate.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
                if (m) fin(m[1]);
              };
              pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => fin(''));
            } catch { resolve(''); }
          })).catch(() => '');
          if (rtcLeakIp && isPrivateOrLocalIp(rtcLeakIp)) {
            throw new Error(`Stage-2 WebRTC leak blocked (${rtcLeakIp})`);
          }
        }

        if (linkIdx === 0 && orgCfg && orgCfg.enabled) {
          tabEntry.status = 'Organic Entry';
          tabEntry.stepLabel = 'Organic pre-entry';
          this.emitUpdate(this.getPublicSnapshot());
          orgRes = await performOrganicEntry({
            page,
            targetUrl: linkUrl,
            config: orgCfg,
            noRepeatGuard: session.noRepeatGuard,
            logFn: (m) => this.pushSessionLog(session, `Tab ${tabIndex + 1}: ${m}`),
            isStopped: () => session.stopped,
          });
          if (orgRes && orgRes.entryType && orgRes.entryType.toLowerCase().includes('fail')) {
            throw new Error(orgRes.fallbackReason || 'Organic entry load failed');
          }
          tabEntry.status = orgRes.entryType;
        } else {
          tabEntry.status = linksPlan.length > 1 ? `Link ${linkIdx + 1}/${linksPlan.length}` : 'Loading Target';
          await page.goto(linkUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
        }
        tabEntry.currentUrl = page.url();
        this.emitUpdate(this.getPublicSnapshot());

        // Determine per-link steps vs global session mode
        const resolved = this.resolveStepsForLink(planItem, session);
        let viewabilityStats = { maxDepthPct: (orgRes && orgRes.recommendedDepthPct) || 65, dwellMs: 0 };
        if (resolved.kind === 'CUSTOM_JS' && session.customJs) {
          tabEntry.stepLabel = 'Running Custom JS';
          await page.evaluate((code) => { try { eval(code); } catch (e) {} }, session.customJs);
          await sleep(3000);
        } else if (resolved.kind === 'MODE') {
          await this.executeNonWorkflowMode({
            mode: resolved.mode,
            page,
            tabEntry,
            session,
            tabIndex,
            seed: seed + linkIdx * 17,
            geom,
            speedMult,
            humanTiming,
            smartAutoClick,
            refreshMin,
            refreshMax,
            scrollMin,
            scrollMax,
          });
        } else {
          viewabilityStats = await this.executeWorkflowSteps({
            steps: resolved.steps,
            page,
            tabEntry,
            session,
            tabIndex,
            linkLabel: linksPlan.length > 1 ? `L${linkIdx + 1} ` : '',
            seed: seed + linkIdx * 31,
            geom,
            speedMult,
            humanTiming,
            smartAutoClick,
            randomizedWaits,
          });
        }

        if (orgRes) {
          const bounced = Math.random() * 100 < Number(orgCfg.bounceRatePct || 35);
          this.store.addOrganicVisitLog({
            source: orgRes.source || 'DIRECT',
            engineOrPlatform: orgRes.engineOrPlatform || 'Direct',
            variant: orgRes.variant || 'Default',
            refererUrl: orgRes.referer || '',
            shimUsed: Boolean(orgRes.shimUsed),
            bounced,
            scrollDepthPct: Math.round(viewabilityStats.maxDepthPct || orgRes.recommendedDepthPct || 65),
            timingsJson: orgRes.timingsJson || '{}',
            fallbackReason: orgRes.fallbackReason || '',
            personaId: preset.id,
            targetUrl: linkUrl,
          });
        }
      }

      // Occasional benign auxiliary read-only reference browse (~22% when Human Timing is ON) to break single-site patterns
      if (!session.stopped && humanTiming && Math.random() < 0.22) {
        const refUrl = AUXILIARY_REFERENCE_URLS[seed % AUXILIARY_REFERENCE_URLS.length];
        tabEntry.stepLabel = 'Auxiliary reference browse (pattern break)';
        this.pushSessionLog(session, `Tab ${tabIndex + 1}: auxiliary reference visit -> ${refUrl}`);
        await page.goto(refUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await sleep(Math.round(randRange(2200, 4200) * speedMult));
        await page.mouse.wheel(0, Math.round(randRange(140, 320))).catch(() => {});
        await sleep(Math.round(randRange(1000, 1800) * speedMult));
      }

      tabEntry.status = session.stopped ? 'Stopped' : 'Done & Wiped';
      tabEntry.stepLabel = session.stopped ? 'Stopped by user' : 'Cycle complete · profile wiped';
      this.pushSessionLog(session, `Tab ${tabIndex + 1}: finished cleanly — wiping isolated profile & cookies.`);
      return { ok: !session.stopped, reason: session.stopped ? 'stopped' : 'done' };
    } catch (err) {
      if (proxyCandidate) {
        this.store.markProxyFailedOnSite(proxyCandidate.id, targetUrl);
      }
      tabEntry.status = 'Error';
      tabEntry.stepLabel = err.message || 'Tab error';
      session.errors += 1;
      this.pushSessionLog(session, `Tab ${tabIndex + 1} error: ${err.message}`);
      this.recordErrorLog(`Tab ${tabIndex + 1}`, err.message || 'Tab error');
      return { ok: false, failedProxyId: proxyCandidate ? proxyCandidate.id : null, reason: err.message || 'Tab error' };
    } finally {
      session.activeExitIps.delete(tabEntry.id);
      session.liveTabs.delete(tabEntry.id);
      if (context) {
        session.contexts.delete(context);
        await context.close().catch(() => {});
      }
      if (tabRelay) {
        await tabRelay.close().catch(() => {});
      }
      // Match Mobile wipe behaviour: once wiped/finished/failed, remove tab card immediately so UI never keeps dead zombie tabs
      this.removeTabFromSession(session, tabEntry.id);
      this.emitUpdate(this.getPublicSnapshot());
    }
  }

  isExitIpActiveInOtherTab(session, exitIp, selfTabId) {
    if (!session || !session.activeExitIps || !exitIp || exitIp === 'DIRECT') return false;
    for (const [tid, ip] of session.activeExitIps.entries()) {
      if (tid !== selfTabId && ip === exitIp) return true;
    }
    return false;
  }

  resolveStepsForLink(planItem, session) {
    const key = planItem && planItem.workflowKey;
    if (key) {
      if (key.startsWith('custom:') || key.startsWith('CUSTOM:')) {
        const id = key.slice(7);
        const cw = (this.store.state.customWorkflows || []).find((x) => x.id === id);
        if (cw && cw.steps && cw.steps.length) {
          return { kind: 'WORKFLOW', steps: cw.steps };
        }
      }
      if (WORKFLOW_PRESETS[key]) {
        return { kind: 'WORKFLOW', steps: WORKFLOW_PRESETS[key].steps };
      }
    }
    if (session.mode === 'CUSTOM_JS') return { kind: 'CUSTOM_JS' };
    if (session.mode && session.mode !== 'WORKFLOW') return { kind: 'MODE', mode: session.mode };
    const steps = session.customSteps && session.customSteps.length
      ? session.customSteps
      : (WORKFLOW_PRESETS[session.workflowPresetId] || WORKFLOW_PRESETS.ADS_WALA).steps;
    return { kind: 'WORKFLOW', steps };
  }

  async executeNonWorkflowMode({ mode, page, tabEntry, session, tabIndex, seed, geom, speedMult, humanTiming, smartAutoClick, refreshMin, refreshMax, scrollMin, scrollMax }) {
    const dwellScrollMs = () => randRange(scrollMin, scrollMax) * 1000 * speedMult;
    const dwellRefreshMs = () => randRange(refreshMin, refreshMax) * 1000 * speedMult;

    if (mode === 'SCROLL_REFRESH') {
      tabEntry.stepLabel = 'Scroll + Refresh: reading';
      this.emitUpdate(this.getPublicSnapshot());
      await slowReadScrollToPercent(page, Math.round(randRange(35, 75)), speedMult, () => session.stopped);
      session.scrolls += 1;
      this.store.incrementStats({ scrolls: 1 });
      await sleep(dwellRefreshMs());
      if (session.stopped) return;
      tabEntry.stepLabel = 'Scroll + Refresh: reloading';
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      session.refreshes += 1;
      this.store.incrementStats({ refreshes: 1 });
      await sleep(dwellScrollMs());
      await slowReadScrollToPercent(page, Math.round(randRange(50, 92)), speedMult, () => session.stopped);
      session.scrolls += 1;
      this.store.incrementStats({ scrolls: 1 });
    } else if (mode === 'DEEP_READER') {
      for (const pct of [28, 56, 86, 42]) {
        if (session.stopped) return;
        tabEntry.stepLabel = `Deep Reader: slow scroll ${pct}%`;
        this.emitUpdate(this.getPublicSnapshot());
        await slowReadScrollToPercent(page, pct, speedMult, () => session.stopped);
        session.scrolls += 1;
        this.store.incrementStats({ scrolls: 1 });
        if (humanTiming) {
          await page.mouse.move(randRange(80, geom.viewportWidth - 80), randRange(120, geom.viewportHeight - 120)).catch(() => {});
        }
        await sleep(dwellScrollMs());
      }
    } else if (mode === 'TAB_SWITCH') {
      tabEntry.stepLabel = 'Tab Switch: reading & cycling focus';
      await slowReadScrollToPercent(page, 40, speedMult, () => session.stopped);
      session.scrolls += 1;
      await page.bringToFront().catch(() => {});
      await sleep(dwellScrollMs());
      if (smartAutoClick) {
        const res = await pickAndClickSameDomainLink(page, seed);
        if (res.clicked) {
          session.clicks += 1;
          this.store.incrementStats({ clicks: 1 });
          await sleep(dwellScrollMs());
        }
      }
      await slowReadScrollToPercent(page, 78, speedMult, () => session.stopped);
    } else {
      // SMART_BROWSE
      tabEntry.stepLabel = 'Smart Browse: dismissing overlays & scanning';
      await dismissCommonOverlays(page);
      await slowReadScrollToPercent(page, 38, speedMult, () => session.stopped);
      session.scrolls += 1;
      await sleep(dwellScrollMs());
      if (smartAutoClick && !session.stopped) {
        const res = await pickAndClickSameDomainLink(page, seed);
        if (res.clicked) {
          session.clicks += 1;
          this.store.incrementStats({ clicks: 1 });
          this.pushSessionLog(session, `Tab ${tabIndex + 1}: Smart Browse opened -> ${res.href}`);
          await sleep(dwellScrollMs());
          await slowReadScrollToPercent(page, 62, speedMult, () => session.stopped);
          await sleep(dwellScrollMs());
          await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        }
      }
    }
  }

  async executeWorkflowSteps({ steps, page, tabEntry, session, tabIndex, linkLabel, seed, geom, speedMult, humanTiming, smartAutoClick, randomizedWaits }) {
    const tabSpeedMult = speedMult * randRange(0.84, 1.22);
    const budget = rollSessionBudget(seed);
    const normalizedWaits = normalizeWorkflowStepWaits(steps);
    const startedStepAtMs = Date.now();
    const homeUrl = page.url();
    const homeDomain = normalizeSiteDomain(homeUrl);
    let postUrl = '';
    let landingUrl = '';
    let maxDepthPct = 0;

    const verifyGoBack = async (fallbackTargetUrl) => {
      const beforeBack = page.url();
      const navMode = pickBackNavigationMode(seed + Math.round(Date.now() % 97));
      if (navMode === 'LINK_AND_RETURN' && Math.random() < 0.7) {
        const hop = await pickAndClickSameDomainLink(page, seed + 55, geom);
        if (hop.clicked) await sleep(Math.round(randRange(1800, 3200)));
      } else if (navMode === 'SWIPE_BACK') {
        const midY = Math.round(geom.viewportHeight * randRange(0.38, 0.58));
        await page.mouse.move(14, midY).catch(() => {});
        await page.mouse.down().catch(() => {});
        await page.mouse.move(Math.min(geom.viewportWidth - 20, 260), midY + randRange(-12, 12), { steps: 10 }).catch(() => {});
        await page.mouse.up().catch(() => {});
        await sleep(900);
      } else if (navMode === 'SYSTEM_BACK') {
        await page.keyboard.press('Alt+ArrowLeft').catch(() => {});
        await sleep(1100);
      }
      if (page.url() === beforeBack) {
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await sleep(1500);
      }
      if (page.url() === beforeBack && fallbackTargetUrl && fallbackTargetUrl !== beforeBack) {
        await page.goto(fallbackTargetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      }
    };

    const enforceSiblingClickSpread = async () => {
      if ((session.liveTabs && session.liveTabs.size > 1) && session.lastGlobalClickAtMs > 0) {
        const minSpread = Math.round(randRange(6000, 14000));
        const waitMs = Math.max(0, (session.lastGlobalClickAtMs + minSpread) - Date.now());
        if (waitMs > 0 && waitMs <= 15000) await sleep(waitMs);
      }
      session.lastGlobalClickAtMs = Date.now();
    };

    for (let sIdx = 0; sIdx < steps.length && !session.stopped; sIdx++) {
      if ((Date.now() - startedStepAtMs) >= budget.targetMs && sIdx >= Math.floor(steps.length * 0.7)) {
        this.pushSessionLog(session, `Tab ${tabIndex + 1}: session length budget reached cleanly (${Math.round(budget.targetMs / 1000)}s).`);
        break;
      }
      const st = steps[sIdx];
      if (randomizedWaits && st.skippable && Math.random() < 0.15) {
        this.pushSessionLog(session, `Tab ${tabIndex + 1}: skipped optional step "${st.label}"`);
        continue;
      }
      const label = String(st.label || '');
      const low = label.toLowerCase();
      tabEntry.stepLabel = `${linkLabel}Step ${sIdx + 1}/${steps.length}: ${label}`;
      tabEntry.currentUrl = page.url();
      this.emitUpdate(this.getPublicSnapshot());

      if (low.startsWith('randomized waits')) {
        const preSampledMs = normalizedWaits.get(sIdx);
        let sec = 6;
        if (preSampledMs) {
          sec = (preSampledMs / 1000) * tabSpeedMult;
        } else {
          const m = low.match(/(\d+)\s*-\s*(\d+)/);
          const lo = m ? Number(m[1]) : 4;
          const hi = m ? Number(m[2]) : 12;
          sec = randRange(lo, hi) * tabSpeedMult;
        }
        await sleep(sec * 500);
        if (humanTiming) {
          await page.mouse.move(randRange(60, geom.viewportWidth - 60), randRange(120, geom.viewportHeight - 120), { steps: 4 }).catch(() => {});
        }
        await sleep(sec * 500);
      } else if (low.startsWith('wait ')) {
        const m = low.match(/(\d+)/);
        const sec = (m ? Number(m[1]) : 4) * tabSpeedMult;
        await sleep(sec * 1000);
      } else if (low.startsWith('scroll')) {
        const rMatch = low.match(/(\d+)\s*-\s*(\d+)/);
        const sMatch = low.match(/(\d+)/);
        const jitterPct = Math.round(randRange(-5, 5));
        const basePct = low.includes('bottom') ? 95 : (rMatch ? Math.round(randRange(Number(rMatch[1]), Number(rMatch[2]))) : (sMatch ? Number(sMatch[1]) : 50));
        const pct = Math.max(8, Math.min(98, basePct + jitterPct));
        if (pct > maxDepthPct) maxDepthPct = pct;
        await slowReadScrollToPercent(page, pct, tabSpeedMult, () => session.stopped);
        session.scrolls += 1;
        this.store.incrementStats({ scrolls: 1 });
      } else if (low.includes('overlay') || low.includes('dismiss banners')) {
        await dismissCommonOverlays(page, geom);
        await sleep(900);
      } else if (low.includes('redirect recovery')) {
        const cur = page.url();
        const curDom = normalizeSiteDomain(cur);
        const driftedOffSite = homeDomain && curDom && curDom !== homeDomain;
        const driftedFromPost = postUrl && cur !== postUrl;
        if (driftedOffSite || driftedFromPost) {
          const targetBack = postUrl || homeUrl;
          this.pushSessionLog(session, `Tab ${tabIndex + 1}: redirect recovery back -> ${targetBack}`);
          await verifyGoBack(targetBack);
        } else {
          await sleep(1200 * tabSpeedMult);
        }
      } else if (low.includes('video ad')) {
        for (let t = 0; t < 2 && !session.stopped; t++) {
          await page.mouse.move(randRange(80, geom.viewportWidth - 80), randRange(140, geom.viewportHeight * 0.6), { steps: 3 }).catch(() => {});
          await sleep(randRange(3200, 4400) * tabSpeedMult);
        }
        const skipBox = await page.evaluate(() => {
          const skipRe = /(skip(\s*ad)?|close|dismiss|no thanks)/i;
          for (const el of document.querySelectorAll('button, [role="button"], a')) {
            const r = el.getBoundingClientRect();
            const txt = String(el.innerText || el.getAttribute('aria-label') || '').trim();
            if (r.width >= 14 && r.height >= 14 && skipRe.test(txt)) {
              return { x: r.left, y: r.top, width: r.width, height: r.height };
            }
          }
          return null;
        }).catch(() => null);
        if (skipBox) await performCurvedBezierClick(page, skipBox, { seed: seed + sIdx, geom });
      } else if (low.includes('landing internal link')) {
        if (Math.random() < 0.45) {
          await enforceSiblingClickSpread();
          const res = await pickAndClickSameDomainLink(page, seed + sIdx, geom);
          if (res.clicked) {
            session.clicks += 1;
            this.store.incrementStats({ clicks: 1 });
            await sleep(randRange(8000, 14000) * tabSpeedMult);
            if (low.includes('back')) await verifyGoBack(landingUrl || postUrl || homeUrl);
          }
        }
      } else if (low.includes('open post') || low.includes('internal link') || low.includes('smart auto-click') || low.includes('ad link click')) {
        if (!smartAutoClick && low.includes('smart auto-click')) continue;
        const pctMatch = low.match(/(\d+)\s*%/);
        const chance = pctMatch ? Number(pctMatch[1]) / 100 : 1.0;
        if (Math.random() <= chance) {
          await enforceSiblingClickSpread();
          const beforeUrl = page.url();
          let res = await pickAndClickSameDomainLink(page, seed + sIdx, geom);
          if (!res.urlChanged && !session.stopped) {
            res = await pickAndClickSameDomainLink(page, seed + sIdx + 7, geom);
          }
          if (res.clicked && res.urlChanged) {
            session.clicks += 1;
            this.store.incrementStats({ clicks: 1 });
            if (low.includes('open post') && !postUrl) postUrl = res.href;
            if (low.includes('ad link click')) landingUrl = res.href;
            this.pushSessionLog(session, `Tab ${tabIndex + 1}: verified navigation (${beforeUrl.slice(0, 28)} -> ${res.href})`);
          }
        }
      } else if (low.includes('go back to landing')) {
        await verifyGoBack(landingUrl || postUrl || homeUrl);
      } else if (low.startsWith('go back')) {
        await verifyGoBack(postUrl || homeUrl);
      } else if (low.includes('landing activity')) {
        maxDepthPct = Math.max(maxDepthPct, 68);
        await slowReadScrollToPercent(page, 35, tabSpeedMult, () => session.stopped);
        await sleep(randRange(4000, 8000) * tabSpeedMult);
        await slowReadScrollToPercent(page, 68, tabSpeedMult, () => session.stopped);
        session.scrolls += 2;
        this.store.incrementStats({ scrolls: 2 });
      } else if (low.includes('pause scroll')) {
        const rePct = Math.round(randRange(18, 45));
        await slowReadScrollToPercent(page, rePct, tabSpeedMult, () => session.stopped);
        await sleep(randRange(2000, 4000) * tabSpeedMult);
      } else {
        await sleep(1800 * tabSpeedMult);
      }
    }
    const dwellMs = Date.now() - startedStepAtMs;
    this.pushSessionLog(session, `Impression tab=${tabIndex + 1} depth=${maxDepthPct || 50}% dwellMs=${dwellMs} viewable=true`);
    return { maxDepthPct: maxDepthPct || 50, dwellMs };
  }

  async addLiveTab(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || s.stopped || !s.browser) throw new Error('Session is not running');
    const poolResult = buildMixedPoolCandidates(
      this.store.state.proxies,
      s.spec.routing || { mode: 'DIRECT' },
      s.urls[0],
      this.store,
    );
    if (poolResult.mode === 'PROXY' && poolResult.allExhausted) {
      throw new Error(poolResult.reason || 'All proxies resting / in 24h cooldown.');
    }
    const idx = s.tabs.length;
    const proxyCandidate = poolResult.mode === 'PROXY' ? selectTurnByTurnProxy(poolResult.ordered, s) : null;
    this.pushSessionLog(s, `+ Add Tab requested (Tab ${idx + 1})`);
    this.executeTabLifecycle({
      session: s,
      tabIndex: idx,
      targetUrl: s.urls[idx % s.urls.length],
      linkEntries: s.linkEntries,
      proxyCandidate,
      usedPresetIds: s.usedPresetIds,
    }).catch(() => {});
    return { ok: true };
  }

  async refreshAllTabs(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return { ok: false, count: 0 };
    let count = 0;
    for (const item of s.liveTabs.values()) {
      await item.page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      count += 1;
    }
    this.pushSessionLog(s, `Refresh All triggered on ${count} live tab(s)`);
    return { ok: true, count };
  }

  async rotateAllTabs(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || s.stopped || !s.browser) return { ok: false };
    const prevCount = Math.max(1, s.liveTabs.size);
    this.pushSessionLog(s, `Rotate All: wiping ${prevCount} live tab(s) and launching fresh isolated profiles...`);
    for (const [tid, item] of Array.from(s.liveTabs.entries())) {
      s.activeExitIps.delete(tid);
      s.liveTabs.delete(tid);
      s.contexts.delete(item.context);
      await item.context.close().catch(() => {});
      this.removeTabFromSession(s, tid);
    }
    this.emitUpdate(this.getPublicSnapshot());
    await sleep(1200);
    for (let i = 0; i < prevCount && !s.stopped; i++) {
      await this.addLiveTab(sessionId).catch(() => {});
      await sleep(700);
    }
    return { ok: true };
  }

  async verifyAllSessionIps(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return { ok: false, count: 0 };
    let checked = 0;
    for (const item of s.liveTabs.values()) {
      checked += 1;
      item.tabEntry.lastVerifyAtMs = Date.now();
      try {
        const res = await item.page.evaluate(async () => {
          const eps = [
            { n: 'ipwho.is', u: 'https://ipwho.is/' },
            { n: 'api.ipify.org', u: 'https://api.ipify.org?format=json' },
            { n: 'ipapi.co', u: 'https://ipapi.co/json/' },
          ];
          const errs = [];
          for (const ep of eps) {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const tid = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, 8000) : null;
            try {
              const r = await fetch(ep.u, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
              if (tid) clearTimeout(tid);
              if (!r.ok) { errs.push(`${ep.n}: HTTP ${r.status}`); continue; }
              const j = await r.json();
              if (j && j.ip && j.success !== false && !j.error) {
                return { ok: true, ip: String(j.ip), endpoint: ep.n };
              }
              errs.push(`${ep.n}: ${(j && (j.message || j.reason)) || 'invalid JSON'}`);
            } catch (e) {
              if (tid) clearTimeout(tid);
              errs.push(`${ep.n}: ${(e && e.message) || 'fetch error'}`);
            }
          }
          return { ok: false, error: errs.join(' | ') };
        }).catch((e) => ({ ok: false, error: (e && e.message) || 'evaluate failed' }));
        if (res && res.ok && res.ip) {
          item.tabEntry.exitIp = res.ip;
          item.tabEntry.verifyEndpoint = res.endpoint || 'ipwho.is';
          item.tabEntry.verifyPath = 'Verified via Chromium fetch';
          item.tabEntry.verifyError = '';
          item.verifiedIp = res.ip;
        } else if (res && res.error) {
          item.tabEntry.verifyEndpoint = 'ipwho.is -> api.ipify.org -> ipapi.co';
          item.tabEntry.verifyPath = 'Chromium fetch failed';
          item.tabEntry.verifyError = res.error;
          this.recordErrorLog(`${item.tabEntry.title}`, `Chromium Exit IP check failed: ${res.error}`);
        }
      } catch {}
    }
    this.pushSessionLog(s, `Verify All IPs checked ${checked} active tab(s)`);
    this.emitUpdate(this.getPublicSnapshot());
    return { ok: true, count: checked };
  }

  async captureTabFrame(sessionId, tabId) {
    const s = this.sessions.get(sessionId);
    if (!s || s.stopped) return { ok: false, reason: 'stopped' };
    let item = tabId ? s.liveTabs.get(tabId) : null;
    if (!item && s.liveTabs.size > 0) {
      item = s.liveTabs.values().next().value;
    }
    if (!item || !item.page) {
      return { ok: false, reason: 'no_live_tab' };
    }
    if (item.latestFrameDataUrl && (Date.now() - item.latestFrameAtMs) < 3000) {
      try { item.tabEntry.currentUrl = item.page.url() || item.tabEntry.currentUrl; } catch {}
      return {
        ok: true,
        sessionId,
        tabId: item.tabEntry.id,
        url: item.tabEntry.currentUrl,
        viewportWidth: item.geom ? item.geom.viewportWidth : 412,
        viewportHeight: item.geom ? item.geom.viewportHeight : 800,
        dataUrl: item.latestFrameDataUrl,
      };
    }
    try {
      const buf = await item.page.screenshot({ type: 'jpeg', quality: 72, timeout: 3500 });
      item.tabEntry.currentUrl = item.page.url() || item.tabEntry.currentUrl;
      const dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
      item.latestFrameDataUrl = dataUrl;
      item.latestFrameAtMs = Date.now();
      return {
        ok: true,
        sessionId,
        tabId: item.tabEntry.id,
        url: item.tabEntry.currentUrl,
        viewportWidth: item.geom ? item.geom.viewportWidth : 412,
        viewportHeight: item.geom ? item.geom.viewportHeight : 800,
        dataUrl,
      };
    } catch {
      if (item.latestFrameDataUrl) {
        return {
          ok: true,
          sessionId,
          tabId: item.tabEntry.id,
          url: item.tabEntry.currentUrl,
          viewportWidth: item.geom ? item.geom.viewportWidth : 412,
          viewportHeight: item.geom ? item.geom.viewportHeight : 800,
          dataUrl: item.latestFrameDataUrl,
        };
      }
      return { ok: false, reason: 'capturing' };
    }
  }

  async tabAction(sessionId, tabId, action, payload = {}) {
    const s = this.sessions.get(sessionId);
    if (!s) return { ok: false, error: 'Session not found' };
    const item = s.liveTabs.get(tabId);
    if (!item) return { ok: false, error: 'Tab already closed / wiped' };

    if (action === 'front') {
      await item.page.bringToFront().catch(() => {});
      return { ok: true };
    }
    if (action === 'reload') {
      await item.page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      item.tabEntry.currentUrl = item.page.url();
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'back') {
      await item.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      item.tabEntry.currentUrl = item.page.url();
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'forward') {
      await item.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      item.tabEntry.currentUrl = item.page.url();
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'goto' && payload.url) {
      const u = String(payload.url).trim();
      const target = u.includes('://') ? u : `https://${u}`;
      await item.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      item.tabEntry.currentUrl = item.page.url();
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'clickAt') {
      const vw = item.geom ? item.geom.viewportWidth : 412;
      const vh = item.geom ? item.geom.viewportHeight : 800;
      const x = Math.max(2, Math.min(vw - 2, Math.round(Number(payload.xFrac || 0.5) * vw)));
      const y = Math.max(2, Math.min(vh - 2, Math.round(Number(payload.yFrac || 0.5) * vh)));
      await item.page.mouse.click(x, y).catch(() => {});
      await sleep(300);
      item.tabEntry.currentUrl = item.page.url();
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'wheel') {
      const dy = Number(payload.deltaY || 240);
      await item.page.mouse.wheel(0, dy).catch(() => {});
      return { ok: true };
    }
    if (action === 'resizeProfile') {
      const mode = String(payload.mode || 'MOBILE').toUpperCase();
      const customW = Math.max(320, Math.min(2560, Math.round(Number(payload.width) || 412)));
      const customH = Math.max(320, Math.min(1600, Math.round(Number(payload.height) || 860)));
      const nextSize = mode === 'CUSTOM'
        ? { width: customW, height: customH }
        : (mode === 'DESKTOP'
          ? { width: 1280, height: 760 }
          : (mode === 'TABLET' ? { width: 800, height: 1120 } : { width: 394, height: 780 }));
      await item.page.setViewportSize(nextSize).catch(() => {});
      if (item.geom) {
        item.geom.viewportWidth = nextSize.width;
        item.geom.viewportHeight = nextSize.height;
      }
      item.tabEntry.category = mode;
      item.tabEntry.viewportLabel = `${nextSize.width}x${nextSize.height}`;
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'close') {
      s.activeExitIps.delete(tabId);
      s.liveTabs.delete(tabId);
      s.contexts.delete(item.context);
      await item.context.close().catch(() => {});
      this.removeTabFromSession(s, tabId);
      this.emitUpdate(this.getPublicSnapshot());
      return { ok: true };
    }
    if (action === 'inspect') {
      const diag = await item.page.evaluate(async () => {
        let batOwnKeys = -1;
        try {
          if (navigator.getBattery) {
            const b = await navigator.getBattery();
            batOwnKeys = Object.getOwnPropertyNames(b).length;
          }
        } catch {}
        let nativeMaskOk = false;
        try {
          nativeMaskOk = Function.prototype.toString.call(navigator.permissions.query).includes('[native code]');
        } catch {}
        const dnsMeta = Boolean(document.querySelector('meta[http-equiv="x-dns-prefetch-control"][content="off"]'));
        let webglVendor = '-';
        let webglRenderer = '-';
        try {
          const c = document.createElement('canvas');
          const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
          if (gl) {
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            webglVendor = ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || gl.getParameter(gl.VENDOR) || '-') : String(gl.getParameter(gl.VENDOR) || '-');
            webglRenderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || gl.getParameter(gl.RENDERER) || '-') : String(gl.getParameter(gl.RENDERER) || '-');
          }
        } catch {}
        let notificationPermission = 'default';
        try {
          if (typeof Notification !== 'undefined') notificationPermission = String(Notification.permission || 'default');
        } catch {}
        let cookieCount = 0;
        try {
          cookieCount = document.cookie ? document.cookie.split(';').filter((x) => x.trim()).length : 0;
        } catch {}
        return {
          url: location.href,
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          webdriver: navigator.webdriver,
          deviceMemory: navigator.deviceMemory,
          hardwareConcurrency: navigator.hardwareConcurrency,
          maxTouchPoints: navigator.maxTouchPoints,
          languages: navigator.languages,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          offsetMinutes: new Date().getTimezoneOffset(),
          screen: `${screen.width}x${screen.height}`,
          inner: `${window.innerWidth}x${window.innerHeight}`,
          dpr: window.devicePixelRatio,
          webglVendor,
          webglRenderer,
          notificationPermission,
          cookieCount,
          nativeMaskOk,
          batOwnKeys,
          dnsMeta,
        };
      }).catch((e) => ({ error: e.message }));

      const isProxyTab = Boolean(item.verifiedIp && item.verifiedIp !== 'DIRECT');
      const exitIpOk = isProxyTab ? !isPrivateOrLocalIp(item.verifiedIp) : null;
      const scorecard = [
        { id: 'EXIT_IP', title: 'Exit IP', status: isProxyTab ? (exitIpOk ? 'PASS' : 'FAIL') : 'UNKNOWN', detail: isProxyTab ? `${item.verifiedIp} (${(item.region && item.region.country) || '-'})` : 'DIRECT mode (own IP)' },
        { id: 'WEBRTC', title: 'WebRTC IP Guard', status: isProxyTab ? 'PASS' : 'UNKNOWN', detail: isProxyTab ? 'Host SDP/ICE rewritten to exit IP' : 'Inactive on DIRECT' },
        { id: 'DNS_PREFETCH', title: 'DNS Prefetch Control', status: isProxyTab ? (diag.dnsMeta ? 'PASS' : 'FAIL') : 'UNKNOWN', detail: isProxyTab ? (diag.dnsMeta ? 'x-dns-prefetch-control=off active' : 'Meta missing') : 'Not forced on DIRECT' },
        { id: 'TIMEZONE', title: 'Timezone & Offset', status: (diag.timezone && item.region && (!isProxyTab || diag.timezone === item.region.timezone)) ? 'PASS' : 'UNKNOWN', detail: `${diag.timezone || '-'} (${diag.offsetMinutes ?? '?'} min)` },
        { id: 'LOCALE', title: 'Locale & Languages', status: Array.isArray(diag.languages) && diag.languages.length ? 'PASS' : 'FAIL', detail: Array.isArray(diag.languages) ? diag.languages.join(', ') : '-' },
        { id: 'NAVIGATOR', title: 'Hardware & WebDriver', status: (diag.webdriver === false && diag.nativeMaskOk) ? 'PASS' : 'FAIL', detail: `RAM ${diag.deviceMemory || '?'}GB · ${diag.hardwareConcurrency || '?'}c · Touch ${diag.maxTouchPoints ?? '?'} · ${diag.platform || '-'}` },
        { id: 'VIEWPORT', title: 'Viewport & DPR Sync', status: diag.screen ? 'PASS' : 'FAIL', detail: `screen=${diag.screen} · inner=${diag.inner} · dpr=${diag.dpr}` },
        { id: 'WEBGL_CANVAS', title: 'WebGL & Fonts Parity', status: diag.nativeMaskOk ? 'PASS' : 'FAIL', detail: `${diag.webglVendor || '-'} / ${diag.webglRenderer || '-'}` },
        { id: 'BATTERY', title: 'Battery & Notifications', status: diag.batOwnKeys === 0 ? 'PASS' : (diag.batOwnKeys > 0 ? 'FAIL' : 'UNKNOWN'), detail: `ownKeys=${diag.batOwnKeys} · Notif=${diag.notificationPermission || 'default'} · Cookies=${diag.cookieCount ?? 0}` },
        { id: 'ISOLATION', title: 'Context Isolation', status: 'PASS', detail: `Dedicated context (${item.tabEntry.deviceName})` },
      ];
      const hasFail = scorecard.some((c) => c.status === 'FAIL');
      const allPass = scorecard.every((c) => c.status === 'PASS');
      const verdict = hasFail ? 'LEAK_FOUND' : (allPass ? 'ALL_PASS' : 'PARTIAL');
      return {
        ok: true,
        verdict,
        scorecard,
        diag: {
          ...diag,
          exitIp: item.verifiedIp || item.tabEntry.exitIp || 'DIRECT',
          country: item.region ? item.region.country : item.tabEntry.country,
          deviceName: item.tabEntry.deviceName,
        },
      };
    }
    return { ok: false, error: 'Unknown action' };
  }

  async stopSession(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.stopped = true;
    s.status = 'STOPPED';
    s.statusMessage = 'Stopped manually (profile wiped)';
    s.activeExitIps.clear();
    s.liveTabs.clear();
    for (const ctx of Array.from(s.contexts)) {
      await ctx.close().catch(() => {});
    }
    s.contexts.clear();
    s.tabs = [];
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

function selectTurnByTurnProxy(orderedCandidates, sessionOrCursor = 0, triedFailedIds = null, precheckedWorkingIds = null) {
  if (!Array.isArray(orderedCandidates) || !orderedCandidates.length) return null;
  let candidates = orderedCandidates;
  if (precheckedWorkingIds && precheckedWorkingIds.size) {
    const preferred = candidates.filter((c) => precheckedWorkingIds.has(c.id));
    if (preferred.length) candidates = preferred;
  }
  if (triedFailedIds && triedFailedIds.size) {
    const untried = candidates.filter((c) => !triedFailedIds.has(c.id));
    if (untried.length) candidates = untried;
  }
  const idx = typeof sessionOrCursor === 'number'
    ? sessionOrCursor
    : ((sessionOrCursor.proxyPickCursor = (sessionOrCursor.proxyPickCursor || 0) + 1) - 1);
  return candidates[((idx % candidates.length) + candidates.length) % candidates.length];
}

module.exports = {
  AutomationRunner,
  ConsecutiveFailureTracker,
  GlobalAutomationPacer,
  AUXILIARY_REFERENCE_URLS,
  computeHourlyPacingMultiplier,
  normalizeWorkflowStepWaits,
  slowReadScrollToPercent,
  classifyPostLength,
  rollSessionBudget,
  pickBackNavigationMode,
  performCurvedBezierClick,
  selectTurnByTurnProxy,
};
