'use strict';

const { normalizeSiteDomain } = require('./storage');

const SEARCH_URLS = {
  Google: { home: 'https://www.google.com/', search: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`, referer: 'https://www.google.com/' },
  Bing: { home: 'https://www.bing.com/', search: (q) => `https://www.bing.com/search?p=0&q=${encodeURIComponent(q)}`, referer: 'https://www.bing.com/' },
  DuckDuckGo: { home: 'https://duckduckgo.com/', search: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`, referer: 'https://duckduckgo.com/' },
  Yahoo: { home: 'https://search.yahoo.com/', search: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`, referer: 'https://search.yahoo.com/' },
  Brave: { home: 'https://search.brave.com/', search: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`, referer: 'https://search.brave.com/' },
  Startpage: { home: 'https://www.startpage.com/', search: (q) => `https://www.startpage.com/do/dsearch?query=${encodeURIComponent(q)}`, referer: 'https://www.startpage.com/' },
};

const SEARCH_FALLBACK_ORDER = ['Google', 'Bing', 'Brave', 'Startpage', 'DuckDuckGo', 'Yahoo'];

const SOCIAL_URLS = {
  Facebook: { home: 'https://m.facebook.com/', shim: (u) => `https://l.facebook.com/l.php?u=${encodeURIComponent(u)}`, referer: 'https://l.facebook.com/', platformRef: 'https://m.facebook.com/' },
  Instagram: { home: 'https://www.instagram.com/', shim: (u) => `https://l.instagram.com/?u=${encodeURIComponent(u)}`, referer: 'https://l.instagram.com/', platformRef: 'https://www.instagram.com/' },
  X: { home: 'https://mobile.x.com/', shim: (u) => u, referer: 'https://t.co/', platformRef: 'https://x.com/' },
  Reddit: { home: 'https://www.reddit.com/', shim: (u) => u, referer: 'https://out.reddit.com/', platformRef: 'https://www.reddit.com/' },
  Pinterest: { home: 'https://www.pinterest.com/', shim: (u) => u, referer: 'https://www.pinterest.com/', platformRef: 'https://www.pinterest.com/' },
  Telegram: { home: 'https://t.me/', shim: (u) => u, referer: 'https://t.me/', platformRef: 'https://t.me/' },
  YouTube: { home: 'https://m.youtube.com/', shim: (u) => u, referer: 'https://www.youtube.com/', platformRef: 'https://m.youtube.com/' },
  LinkedIn: { home: 'https://www.linkedin.com/', shim: (u) => u, referer: 'https://www.linkedin.com/', platformRef: 'https://www.linkedin.com/' },
};

// 24-hour relative weights matching Android OrganicTrafficCurve (low 2-5 AM, evening peak 6-11 PM)
const DAY_NIGHT_HOURLY_WEIGHTS = [
  0.42, 0.25, 0.14, 0.10, 0.12, 0.20,
  0.34, 0.48, 0.62, 0.72, 0.76, 0.78,
  0.80, 0.77, 0.75, 0.78, 0.84, 0.90,
  0.96, 1.00, 0.98, 0.92, 0.78, 0.58,
];

const BOT_BLOCK_TERMS = ['verify you are human', 'unusual traffic', 'are you a robot', 'captcha', 'bot, please verify', 'enable javascript and cookies to continue'];

const DWELL_PHASES = {
  SEARCH_HOME: [1800, 4200],
  SEARCH_SERP: [3000, 8000],
  SOCIAL_FEED: [2000, 7000],
  SOCIAL_POST: [2000, 5000],
  TARGET_LANDING: [6000, 14000],
  INTERNAL_PAGE: [3500, 9000],
};

function nextGaussian(rng = Math.random) {
  let u1 = 0;
  let u2 = 0;
  while (u1 <= 1e-7) u1 = rng();
  u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

const OrganicTimingEngine = {
  DWELL_PHASES,
  contentDwellMultiplier(contentCharCount = 0) {
    if (contentCharCount <= 1200) return 1.0;
    const extra = Math.max(0, Math.min(1, (contentCharCount - 1200) / 10800));
    return 1.0 + extra;
  },
  sampleLognormalInRange(minMs, maxMs, rng = Math.random) {
    const lo = Math.max(250, Number(minMs) || 500);
    const hi = Math.max(lo, Number(maxMs) || lo);
    if (hi === lo) return lo;
    const z = Math.max(-2.2, Math.min(2.5, nextGaussian(rng)));
    const rawExp = Math.exp(-1.15 + 0.65 * z);
    const u = Math.max(0, Math.min(1, rawExp / (rawExp + 1.0)));
    return Math.round(lo + (hi - lo) * u);
  },
  enforceNonConsecutiveGap(candidateMs, previousDurationMs, minAllowedMs, maxAllowedMs, rng = Math.random) {
    const prev = Number(previousDurationMs || 0);
    if (!prev || prev <= 0) return candidateMs;
    const relDiff = Math.abs(candidateMs - prev) / prev;
    if (relDiff >= 0.20) return candidateMs;
    const lowBound = Math.round(prev * 0.78);
    const highBound = Math.round(prev * 1.22);
    const canGoHigh = highBound <= maxAllowedMs;
    const canGoLow = lowBound >= minAllowedMs;
    if (canGoHigh && (!canGoLow || rng() >= 0.5)) {
      return Math.min(maxAllowedMs, highBound + Math.round(rng() * Math.max(100, (maxAllowedMs - highBound) / 3)));
    }
    if (canGoLow) {
      return Math.max(minAllowedMs, lowBound - Math.round(rng() * Math.max(100, (lowBound - minAllowedMs) / 3)));
    }
    return (maxAllowedMs - prev >= prev - minAllowedMs) ? maxAllowedMs : minAllowedMs;
  },
  sampleDwellMs(phaseKey, { speedMultiplier = 1.0, contentCharCount = 0, previousDurationMs = 0, rng = Math.random } = {}) {
    const range = DWELL_PHASES[phaseKey] || DWELL_PHASES.TARGET_LANDING;
    const raw = this.sampleLognormalInRange(range[0], range[1], rng);
    const contentFactor = phaseKey === 'TARGET_LANDING' ? this.contentDwellMultiplier(contentCharCount) : 1.0;
    const mult = Math.max(0.7, Math.min(1.4, Number(speedMultiplier || 1.0)));
    const jitter = 0.85 + rng() * 0.30; // ±15%
    const computed = Math.max(600, Math.min(45000, Math.round(raw * contentFactor * mult * jitter)));
    const minAllowed = Math.max(600, Math.round(range[0] * 0.65));
    const maxAllowed = phaseKey === 'TARGET_LANDING' ? 45000 : Math.round(range[1] * 1.65);
    return this.enforceNonConsecutiveGap(computed, previousDurationMs, minAllowed, maxAllowed, rng);
  },
};

const OrganicBehaviourDepth = {
  sampleUniqueScrollDepthPct(prevDepthPct = null, rng = Math.random) {
    const candidates = [];
    for (let d = 35; d <= 95; d += 5) {
      if (prevDepthPct === null || prevDepthPct === undefined || Math.abs(d - prevDepthPct) >= 10) {
        candidates.push(d);
      }
    }
    const pool = candidates.length ? candidates : [45, 65, 80];
    return pool[Math.floor(rng() * pool.length)];
  },
};

/**
 * Mirrors Android OrganicNoRepeatGuard:
 * 1) Never repeats the same keyword consecutively when >=2 keywords exist.
 * 2) Never uses the same search engine or social platform 3x in a row.
 * 3) Avoids revisiting the same landing URL within 30 minutes when alternatives exist.
 */
class OrganicNoRepeatGuard {
  constructor() {
    this.lastKeyword = '';
    this.recentEngines = [];
    this.recentSocials = [];
    this.landingVisitedAtMs = new Map();
    this.lastDwellMs = 0;
    this.lastScrollDepthPct = null;
  }

  nextScrollDepthPct() {
    const d = OrganicBehaviourDepth.sampleUniqueScrollDepthPct(this.lastScrollDepthPct);
    this.lastScrollDepthPct = d;
    return d;
  }

  pickKeyword(keywords, fallbackTopic) {
    const clean = Array.from(new Set((Array.isArray(keywords) ? keywords : []).map((k) => String(k).trim()).filter(Boolean)));
    if (!clean.length) return fallbackTopic || 'latest updates';
    const pool = (clean.length > 1 && this.lastKeyword)
      ? clean.filter((k) => k.toLowerCase() !== this.lastKeyword.toLowerCase())
      : clean;
    const effective = pool.length ? pool : clean;
    const chosen = effective[Math.floor(Math.random() * effective.length)];
    this.lastKeyword = chosen;
    return chosen;
  }

  orderEnginesWithout3xRepeat(engines) {
    const clean = (engines || []).filter(Boolean);
    if (clean.length <= 1) return clean;
    const lastTwoSame = this.recentEngines.length >= 2 &&
      this.recentEngines[this.recentEngines.length - 1] === this.recentEngines[this.recentEngines.length - 2];
    const avoid = lastTwoSame ? this.recentEngines[this.recentEngines.length - 1] : null;
    const preferred = avoid ? clean.filter((e) => e !== avoid) : clean;
    const rest = avoid ? clean.filter((e) => e === avoid) : [];
    const ordered = [...preferred, ...rest];
    if (ordered.length) {
      this.recentEngines.push(ordered[0]);
      if (this.recentEngines.length > 4) this.recentEngines.shift();
    }
    return ordered;
  }

  pickSocialPlatform(socials) {
    const clean = (socials || []).filter(Boolean);
    if (!clean.length) return 'Facebook';
    const lastTwoSame = this.recentSocials.length >= 2 &&
      this.recentSocials[this.recentSocials.length - 1] === this.recentSocials[this.recentSocials.length - 2];
    const avoid = lastTwoSame ? this.recentSocials[this.recentSocials.length - 1] : null;
    const pool = (avoid && clean.length > 1) ? clean.filter((s) => s !== avoid) : clean;
    const picked = pool[Math.floor(Math.random() * pool.length)] || clean[0];
    this.recentSocials.push(picked);
    if (this.recentSocials.length > 4) this.recentSocials.shift();
    return picked;
  }

  pickFreshUrl(urls, now = Date.now()) {
    const list = (urls || []).filter(Boolean);
    if (!list.length) return '';
    const cutoff = now - 30 * 60 * 1000;
    const fresh = list.filter((u) => (this.landingVisitedAtMs.get(u) || 0) < cutoff);
    const pool = fresh.length ? fresh : list;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.landingVisitedAtMs.set(chosen, now);
    return chosen;
  }
}

function chooseOrganicChannel(config, rng = Math.random) {
  if (!config || !config.enabled) return 'NONE';
  if (config.sourceMode === 'SEARCH') return 'SEARCH';
  if (config.sourceMode === 'SOCIAL') return 'SOCIAL';
  if (config.sourceMode === 'DIRECT') return 'DIRECT';
  const s = Math.max(0, Number(config.mixSearchPct || 50));
  const so = Math.max(0, Number(config.mixSocialPct || 30));
  const d = Math.max(0, Number(config.mixDirectPct || 20));
  const total = s + so + d || 100;
  const roll = rng() * total;
  if (roll < s) return 'SEARCH';
  if (roll < s + so) return 'SOCIAL';
  return 'DIRECT';
}

function buildSearchKeyword(config, targetUrl) {
  const kws = Array.isArray(config.keywords) ? config.keywords.map((k) => String(k).trim()).filter(Boolean) : [];
  if (kws.length > 0) {
    return kws[Math.floor(Math.random() * kws.length)];
  }
  const domain = normalizeSiteDomain(targetUrl);
  return domain ? domain.replace(/\.[a-z]{2,}$/i, '') : 'latest updates';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(50, ms)));
}

function appendUtmOrClickId(targetUrl, platformName, enabled) {
  if (!enabled) return targetUrl;
  try {
    const u = new URL(targetUrl);
    if (platformName === 'Facebook' && !u.searchParams.has('fbclid')) {
      u.searchParams.set('fbclid', `IwAR${Math.random().toString(36).slice(2, 12)}`);
    } else if (platformName === 'Instagram' && !u.searchParams.has('igshid')) {
      u.searchParams.set('igshid', Math.random().toString(36).slice(2, 14));
    } else if (!u.searchParams.has('utm_source')) {
      u.searchParams.set('utm_source', String(platformName || 'social').toLowerCase());
      u.searchParams.set('utm_medium', 'social');
    }
    return u.toString();
  } catch {
    return targetUrl;
  }
}

async function applyHomepageFirstIfRolled({ page, targetUrl, homepageFirstChancePct, speed, referer, logFn }) {
  const chance = Math.max(0, Math.min(100, Number(homepageFirstChancePct || 0)));
  if (chance <= 0 || Math.random() * 100 >= chance) return false;
  let originUrl = '';
  try {
    const u = new URL(targetUrl);
    if (u.pathname && u.pathname !== '/') {
      originUrl = `${u.origin}/`;
    }
  } catch {
    return false;
  }
  if (!originUrl) return false;
  logFn(`Homepage-first roll hit (${chance}%) -> opening ${originUrl} before deep link`);
  await page.goto(originUrl, { waitUntil: 'domcontentloaded', timeout: 30000, ...(referer ? { referer } : {}) }).catch(() => {});
  const dwell = Math.round((2200 + Math.random() * 2800) * speed);
  await sleep(dwell * 0.5);
  await page.mouse.wheel(0, 140 + Math.round(Math.random() * 180)).catch(() => {});
  await sleep(dwell * 0.5);
  return true;
}

/**
 * Runs Organic Entry BEFORE opening targetUrl. Never opens targetUrl before SERP/Social dwell completes.
 */
async function performOrganicEntry({ page, targetUrl, config, logFn, isStopped, noRepeatGuard = null }) {
  const guard = noRepeatGuard || new OrganicNoRepeatGuard();
  const channel = chooseOrganicChannel(config);
  const speed = Math.max(0.7, Math.min(1.4, Number(config.speedMultiplier || 1.0)));
  const targetDomain = normalizeSiteDomain(targetUrl);
  const hpFirstPct = Number(config.homepageFirstChancePct ?? 25);

  if (channel === 'DIRECT' || channel === 'NONE') {
    logFn('Organic Entry -> DIRECT (clean no-referer entry)');
    const didHome = await applyHomepageFirstIfRolled({ page, targetUrl, homepageFirstChancePct: hpFirstPct, speed, referer: '', logFn });
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000, ...(didHome ? { referer: new URL(targetUrl).origin + '/' } : {}) });
    return {
      source: 'DIRECT',
      engineOrPlatform: 'Direct',
      variant: didHome ? 'Home -> Post' : 'Direct',
      entryType: 'DIRECT',
      referer: '',
      shimUsed: false,
      fallbackReason: '',
      timingsJson: JSON.stringify({ hpFirst: didHome, speed }),
    };
  }

  if (channel === 'SEARCH') {
    const selected = (Array.isArray(config.searchEngines) && config.searchEngines.length)
      ? config.searchEngines.filter((e) => SEARCH_URLS[e])
      : ['Google', 'DuckDuckGo', 'Bing', 'Brave', 'Startpage'];
    const orderedEngines = guard.orderEnginesWithout3xRepeat(
      [...selected, ...SEARCH_FALLBACK_ORDER.filter((e) => !selected.includes(e) && selected.length === 0)],
    );
    const keywordBase = guard.pickKeyword(config.keywords, buildSearchKeyword({ keywords: [] }, targetUrl));
    const engineFailures = {};
    let fallbackNote = '';

    for (let attempt = 0; attempt < orderedEngines.length; attempt++) {
      if (isStopped()) {
        return { source: 'SEARCH', engineOrPlatform: 'Stopped', variant: 'Stopped', entryType: 'STOPPED', referer: '', shimUsed: false, fallbackReason: 'stopped', timingsJson: '{}' };
      }
      const eng = orderedEngines[attempt];
      if ((engineFailures[eng] || 0) >= 2) continue;

      const kw = attempt === 0 ? keywordBase : `${keywordBase} ${targetDomain}`.trim();
      const serpMeta = SEARCH_URLS[eng];
      const serpUrl = serpMeta.search(kw);
      logFn(`Organic Search [${eng}] -> "${kw}"`);

      try {
        await page.goto(serpUrl, { waitUntil: 'domcontentloaded', timeout: 28000 });
        await sleep(1200 * speed);

        const bodyCheck = await page.evaluate(() => ({
          title: String(document.title || '').toLowerCase(),
          text: String((document.body && document.body.innerText) || '').slice(0, 2500).toLowerCase(),
        }));
        const blocked = !bodyCheck.text.trim() || BOT_BLOCK_TERMS.some((w) => bodyCheck.title.includes(w) || bodyCheck.text.includes(w));
        if (blocked) {
          engineFailures[eng] = (engineFailures[eng] || 0) + 1;
          fallbackNote = `${eng} bot-check`;
          logFn(`Search [${eng}] blocked/captcha — waiting 2-4s before next engine`);
          await sleep((2000 + Math.random() * 2000) * speed);
          continue;
        }

        // Initial SERP lognormal dwell (3-8s) + micro-scroll BEFORE looking for target link
        const dwellMs = OrganicTimingEngine.sampleDwellMs('SEARCH_SERP', { speedMultiplier: speed, previousDurationMs: guard.lastDwellMs });
        guard.lastDwellMs = dwellMs;
        await sleep(dwellMs * 0.5);
        await page.mouse.wheel(0, 180 + Math.round(Math.random() * 240));
        await sleep(dwellMs * 0.5);

        // Try clicking a real matching search result link on SERP
        const matchSelector = await page.evaluate((domain) => {
          const links = Array.from(document.querySelectorAll('a[href]'));
          for (let i = 0; i < links.length; i++) {
            const href = String(links[i].href || '');
            if (href.toLowerCase().includes(domain)) {
              links[i].setAttribute('data-wk-serp-hit', '1');
              links[i].removeAttribute('target');
              return 'a[data-wk-serp-hit="1"]';
            }
          }
          return '';
        }, targetDomain);

        if (matchSelector) {
          logFn(`SERP match found on ${eng} -> clicking result`);
          await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
            page.click(matchSelector).catch(() => {}),
          ]);
          const charCnt = await page.evaluate(() => ((document.body && document.body.innerText) || '').length).catch(() => 1800);
          return {
            source: 'SEARCH',
            engineOrPlatform: eng,
            variant: 'SERP Click',
            entryType: `Search (${eng} Click)`,
            referer: serpUrl,
            shimUsed: false,
            fallbackReason: fallbackNote,
            recommendedDepthPct: guard.nextScrollDepthPct(),
            contentCharCount: charCnt,
            targetLandingDwellMs: OrganicTimingEngine.sampleDwellMs('TARGET_LANDING', { speedMultiplier: speed, contentCharCount: charCnt, previousDurationMs: guard.lastDwellMs }),
            timingsJson: JSON.stringify({ serpDwellMs: dwellMs, charCnt, speed }),
          };
        }

        // Direct navigation fallback AFTER SERP load + dwell, preserving search engine referer
        logFn(`No SERP click match on ${eng} -> continuing with search referer`);
        const didHome = await applyHomepageFirstIfRolled({ page, targetUrl, homepageFirstChancePct: hpFirstPct, speed, referer: serpUrl, logFn });
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000, referer: didHome ? (new URL(targetUrl).origin + '/') : serpUrl });
        const charCnt = await page.evaluate(() => ((document.body && document.body.innerText) || '').length).catch(() => 1800);
        return {
          source: 'SEARCH',
          engineOrPlatform: eng,
          variant: didHome ? 'SERP Ref -> Home -> Post' : 'SERP Referer Fallback',
          entryType: `Search (${eng} Ref)`,
          referer: serpUrl,
          shimUsed: false,
          fallbackReason: fallbackNote || 'no_serp_match',
          recommendedDepthPct: guard.nextScrollDepthPct(),
          contentCharCount: charCnt,
          targetLandingDwellMs: OrganicTimingEngine.sampleDwellMs('TARGET_LANDING', { speedMultiplier: speed, contentCharCount: charCnt, previousDurationMs: guard.lastDwellMs }),
          timingsJson: JSON.stringify({ serpDwellMs: dwellMs, hpFirst: didHome, charCnt, speed }),
        };
      } catch (err) {
        engineFailures[eng] = (engineFailures[eng] || 0) + 1;
        fallbackNote = `${eng}: ${err.message}`;
        logFn(`Search [${eng}] error: ${err.message}`);
      }
    }

    logFn('All search engines failed -> clean Direct fallback');
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    return {
      source: 'DIRECT',
      engineOrPlatform: 'Fallback',
      variant: 'All Engines Failed',
      entryType: 'Direct Fallback',
      referer: '',
      shimUsed: false,
      fallbackReason: fallbackNote || 'all_engines_failed',
      timingsJson: JSON.stringify({ speed }),
    };
  }

  // SOCIAL
  const socials = (Array.isArray(config.socialPlatforms) && config.socialPlatforms.length)
    ? config.socialPlatforms.filter((s) => SOCIAL_URLS[s])
    : ['Facebook', 'X', 'Reddit'];
  const platformName = guard.pickSocialPlatform(socials);
  const socialMeta = SOCIAL_URLS[platformName];

  const rawVariant = String(config.entryVariant || 'RANDOM').toUpperCase();
  const usePostStep = rawVariant === 'HOME_PLUS_POST' || (rawVariant === 'RANDOM' && Math.random() < 0.4);
  const ownUrls = Array.isArray(config.ownSocialUrls) ? config.ownSocialUrls.filter((u) => /^https?:\/\//i.test(String(u || '').trim())) : [];

  logFn(`Organic Social [${platformName}] (${usePostStep ? 'Home+Post' : 'Home only'}) -> dwell & referer`);
  let homeDwellMs = 0;
  let postDwellMs = 0;

  try {
    await page.goto(socialMeta.home, { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});
    homeDwellMs = OrganicTimingEngine.sampleDwellMs('SOCIAL_FEED', { speedMultiplier: speed, previousDurationMs: guard.lastDwellMs });
    guard.lastDwellMs = homeDwellMs;
    await sleep(homeDwellMs * 0.45);
    await page.mouse.wheel(0, 160 + Math.round(Math.random() * 200));
    await sleep(homeDwellMs * 0.55);

    if (usePostStep && ownUrls.length) {
      const pickedOwn = guard.pickFreshUrl(ownUrls);
      logFn(`Social Post dwell -> ${pickedOwn}`);
      await page.goto(pickedOwn, { waitUntil: 'domcontentloaded', timeout: 18000, referer: socialMeta.home }).catch(() => {});
      postDwellMs = OrganicTimingEngine.sampleDwellMs('SOCIAL_POST', { speedMultiplier: speed, previousDurationMs: guard.lastDwellMs });
      guard.lastDwellMs = postDwellMs;
      await sleep(postDwellMs * 0.5);
      await page.mouse.wheel(0, 120 + Math.round(Math.random() * 140));
      await sleep(postDwellMs * 0.5);
    }
  } catch {}

  const shimUsed = Boolean(config.outboundShimEnabled !== false);
  const referer = shimUsed ? socialMeta.referer : (socialMeta.platformRef || socialMeta.home);
  const finalTarget = appendUtmOrClickId(targetUrl, platformName, Boolean(config.utmTaggingEnabled));
  const didHome = await applyHomepageFirstIfRolled({ page, targetUrl: finalTarget, homepageFirstChancePct: hpFirstPct, speed, referer, logFn });
  await page.goto(finalTarget, { waitUntil: 'domcontentloaded', timeout: 35000, referer: didHome ? (new URL(finalTarget).origin + '/') : referer });
  const charCnt = await page.evaluate(() => ((document.body && document.body.innerText) || '').length).catch(() => 1800);
  return {
    source: 'SOCIAL',
    engineOrPlatform: platformName,
    variant: usePostStep ? 'Home + Post' : 'Home only',
    entryType: `Social (${platformName})`,
    referer,
    shimUsed,
    fallbackReason: '',
    recommendedDepthPct: guard.nextScrollDepthPct(),
    contentCharCount: charCnt,
    targetLandingDwellMs: OrganicTimingEngine.sampleDwellMs('TARGET_LANDING', { speedMultiplier: speed, contentCharCount: charCnt, previousDurationMs: guard.lastDwellMs }),
    timingsJson: JSON.stringify({ homeDwellMs, postDwellMs, hpFirst: didHome, charCnt, speed }),
  };
}

module.exports = {
  SEARCH_URLS,
  SEARCH_FALLBACK_ORDER,
  SOCIAL_URLS,
  DAY_NIGHT_HOURLY_WEIGHTS,
  OrganicNoRepeatGuard,
  OrganicTimingEngine,
  OrganicBehaviourDepth,
  chooseOrganicChannel,
  buildSearchKeyword,
  performOrganicEntry,
};
