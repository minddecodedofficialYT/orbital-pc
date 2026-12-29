'use strict';

const { normalizeSiteDomain } = require('./storage');

const SEARCH_URLS = {
  Google: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  DuckDuckGo: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  Bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  Brave: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
  Yahoo: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
};

const SOCIAL_URLS = {
  Facebook: { home: 'https://m.facebook.com/', shim: (u) => `https://l.facebook.com/l.php?u=${encodeURIComponent(u)}`, referer: 'https://l.facebook.com/' },
  Instagram: { home: 'https://www.instagram.com/', shim: (u) => `https://l.instagram.com/?u=${encodeURIComponent(u)}`, referer: 'https://l.instagram.com/' },
  X: { home: 'https://x.com/', shim: (u) => u, referer: 'https://t.co/' },
  Reddit: { home: 'https://www.reddit.com/', shim: (u) => u, referer: 'https://out.reddit.com/' },
  YouTube: { home: 'https://m.youtube.com/', shim: (u) => u, referer: 'https://www.youtube.com/' },
  Pinterest: { home: 'https://www.pinterest.com/', shim: (u) => u, referer: 'https://www.pinterest.com/' },
  Telegram: { home: 'https://t.me/', shim: (u) => u, referer: 'https://t.me/' },
  LinkedIn: { home: 'https://www.linkedin.com/', shim: (u) => u, referer: 'https://www.linkedin.com/' },
};

const BOT_BLOCK_TERMS = ['verify you are human', 'unusual traffic', 'are you a robot', 'captcha', 'bot, please verify', 'enable javascript and cookies to continue'];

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

/**
 * Runs Organic Entry BEFORE opening targetUrl. Never opens targetUrl before SERP/Social dwell completes.
 */
async function performOrganicEntry({ page, targetUrl, config, logFn, isStopped }) {
  const channel = chooseOrganicChannel(config);
  const speed = Math.max(0.6, Math.min(1.6, Number(config.speedMultiplier || 1.0)));
  const targetDomain = normalizeSiteDomain(targetUrl);

  if (channel === 'DIRECT' || channel === 'NONE') {
    logFn('Organic Entry -> DIRECT (clean no-referer entry)');
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    return { entryType: 'DIRECT', referer: '' };
  }

  if (channel === 'SEARCH') {
    const engines = (Array.isArray(config.searchEngines) && config.searchEngines.length)
      ? config.searchEngines.filter((e) => SEARCH_URLS[e])
      : ['Google', 'DuckDuckGo', 'Bing', 'Brave'];
    const keywordBase = buildSearchKeyword(config, targetUrl);
    const engineFailures = {};

    for (let attempt = 0; attempt < engines.length; attempt++) {
      if (isStopped()) return { entryType: 'STOPPED', referer: '' };
      const eng = engines[attempt];
      if ((engineFailures[eng] || 0) >= 2) continue;

      const kw = attempt === 0 ? keywordBase : `${keywordBase} ${targetDomain}`.trim();
      const serpUrl = SEARCH_URLS[eng](kw);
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
          logFn(`Search [${eng}] blocked/captcha — waiting before next engine`);
          await sleep((2000 + Math.random() * 2000) * speed);
          continue;
        }

        // Initial SERP dwell (3-8s) + micro-scroll BEFORE looking for target link
        const dwellMs = Math.round((3000 + Math.random() * 5000) * speed);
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
          return { entryType: `Search (${eng} Click)`, referer: serpUrl };
        }

        // Retry keyword once on same engine or move next; final fallback navigates with referer
        logFn(`No SERP click match on ${eng} -> continuing with search referer`);
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000, referer: serpUrl });
        return { entryType: `Search (${eng} Ref)`, referer: serpUrl };
      } catch (err) {
        engineFailures[eng] = (engineFailures[eng] || 0) + 1;
        logFn(`Search [${eng}] error: ${err.message}`);
      }
    }

    logFn('All search engines failed -> clean Direct fallback');
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    return { entryType: 'Direct Fallback', referer: '' };
  }

  // SOCIAL
  const socials = (Array.isArray(config.socialPlatforms) && config.socialPlatforms.length)
    ? config.socialPlatforms.filter((s) => SOCIAL_URLS[s])
    : ['Facebook', 'X', 'Reddit'];
  const platformName = socials[Math.floor(Math.random() * socials.length)] || 'Facebook';
  const socialMeta = SOCIAL_URLS[platformName];
  logFn(`Organic Social [${platformName}] -> dwell & referer`);

  try {
    await page.goto(socialMeta.home, { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});
    const dwellMs = Math.round((2000 + Math.random() * 4500) * speed);
    await sleep(dwellMs * 0.5);
    await page.mouse.wheel(0, 160 + Math.round(Math.random() * 200));
    await sleep(dwellMs * 0.5);
  } catch {}

  const referer = config.outboundShimEnabled ? socialMeta.referer : socialMeta.home;
  let finalTarget = targetUrl;
  if (config.utmTaggingEnabled && !finalTarget.includes('fbclid=') && !finalTarget.includes('utm_source=')) {
    const sep = finalTarget.includes('?') ? '&' : '?';
    finalTarget = `${finalTarget}${sep}utm_source=${platformName.toLowerCase()}&utm_medium=social`;
  }
  await page.goto(finalTarget, { waitUntil: 'domcontentloaded', timeout: 35000, referer });
  return { entryType: `Social (${platformName})`, referer };
}

module.exports = {
  SEARCH_URLS,
  SOCIAL_URLS,
  chooseOrganicChannel,
  buildSearchKeyword,
  performOrganicEntry,
};
