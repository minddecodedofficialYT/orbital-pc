'use strict';

const net = require('net');
const tls = require('tls');
const https = require('https');
const { REGION_CATALOG, isPrivateOrLocalIp } = require('../shared/presets');
const { normalizeSiteDomain } = require('./storage');

const SERVER_FREE_PROXY_URL = 'https://orbital.surajitunseen.in/freeproxy-api.php';

function buildRotatingUsername(username, sessionId) {
  const base = String(username || '');
  if (!base) return '';
  if (base.includes('{session}') || base.includes('{rand}')) {
    return base.replace(/\{session\}/g, sessionId).replace(/\{rand\}/g, sessionId);
  }
  if (base.includes('_session-')) return base;
  return base;
}

function buildEffectiveProxyCredentials(proxy, sessionId) {
  const username = buildRotatingUsername(proxy.username, sessionId);
  let password = String(proxy.password || '');
  if (password.includes('{session}') || password.includes('{rand}')) {
    password = password.replace(/\{session\}/g, sessionId).replace(/\{rand\}/g, sessionId);
  }
  return { username, password };
}

function openTunnelSocket(proxy, targetHost, targetPort, creds, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const raw = net.createConnection({ host: proxy.host, port: proxy.port });
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { raw.destroy(); } catch {}
      reject(err);
    };
    raw.setTimeout(timeoutMs, () => fail(new Error(`Timeout after ${timeoutMs}ms`)));
    raw.on('error', fail);

    const protocol = String(proxy.protocol || 'HTTP').toUpperCase();
    raw.once('connect', () => {
      if (protocol === 'SOCKS5') {
        const hasCreds = Boolean(creds.username || creds.password);
        const hello = hasCreds ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
        let stage = 'hello';
        let buf = Buffer.alloc(0);

        const sendConnect = () => {
          const hostBuf = Buffer.from(targetHost, 'utf8');
          const pkt = Buffer.alloc(7 + hostBuf.length);
          pkt[0] = 0x05;
          pkt[1] = 0x01;
          pkt[2] = 0x00;
          pkt[3] = 0x03; // ATYP = DOMAINNAME (remote DNS)
          pkt[4] = hostBuf.length;
          hostBuf.copy(pkt, 5);
          pkt.writeUInt16BE(targetPort, 5 + hostBuf.length);
          stage = 'connect';
          raw.write(pkt);
        };

        raw.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          if (stage === 'hello' && buf.length >= 2) {
            const ver = buf[0];
            const method = buf[1];
            buf = buf.subarray(2);
            if (ver !== 0x05) return fail(new Error('Invalid SOCKS5 greeting'));
            if (method === 0x00) return sendConnect();
            if (method === 0x02) {
              const u = Buffer.from(creds.username || '', 'utf8');
              const p = Buffer.from(creds.password || '', 'utf8');
              const auth = Buffer.alloc(3 + u.length + p.length);
              auth[0] = 0x01;
              auth[1] = u.length;
              u.copy(auth, 2);
              auth[2 + u.length] = p.length;
              p.copy(auth, 3 + u.length);
              stage = 'auth';
              raw.write(auth);
              return;
            }
            return fail(new Error('SOCKS5 auth method rejected'));
          }
          if (stage === 'auth' && buf.length >= 2) {
            const ok = buf[1] === 0x00;
            buf = buf.subarray(2);
            if (!ok) return fail(new Error('SOCKS5 authentication failed'));
            return sendConnect();
          }
          if (stage === 'connect' && buf.length >= 4) {
            if (buf[0] !== 0x05 || buf[1] !== 0x00) {
              return fail(new Error(`SOCKS5 CONNECT failed code=${buf[1]}`));
            }
            settled = true;
            raw.removeAllListeners('data');
            raw.removeAllListeners('error');
            raw.setTimeout(0);
            resolve(raw);
          }
        });
        raw.write(hello);
        return;
      }

      const transport = protocol === 'HTTPS'
        ? tls.connect({ socket: raw, host: proxy.host, servername: proxy.host, rejectUnauthorized: false })
        : raw;

      const onTransportReady = () => {
        const authLine = creds.username || creds.password
          ? `Proxy-Authorization: Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}\r\n`
          : '';
        let respBuf = '';
        const onData = (chunk) => {
          respBuf += chunk.toString('latin1');
          const endIdx = respBuf.indexOf('\r\n\r\n');
          if (endIdx < 0) return;
          transport.removeListener('data', onData);
          const statusLine = respBuf.slice(0, respBuf.indexOf('\r\n'));
          const code = Number(statusLine.split(' ')[1] || 0);
          if (code === 407) return fail(new Error('HTTP 407 Proxy Auth Failed'));
          if (code < 200 || code >= 300) return fail(new Error(`CONNECT failed: ${statusLine}`));
          settled = true;
          transport.removeAllListeners('error');
          transport.setTimeout(0);
          resolve(transport);
        };
        transport.on('error', fail);
        transport.on('data', onData);
        transport.write(
          `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authLine}Proxy-Connection: keep-alive\r\n\r\n`,
        );
      };

      if (protocol === 'HTTPS') transport.once('secureConnect', onTransportReady);
      else onTransportReady();
    });
  });
}

async function httpsGetViaProxy(proxy, urlStr, creds, timeoutMs = 15000) {
  const u = new URL(urlStr);
  const port = Number(u.port) || 443;
  const tunnel = await openTunnelSocket(proxy, u.hostname, port, creds, timeoutMs);
  return new Promise((resolve, reject) => {
    const req = https.get(
      {
        host: u.hostname,
        port,
        path: u.pathname + u.search,
        createConnection: () => tunnel,
        servername: u.hostname,
        headers: { 'User-Agent': 'curl/8.5.0', Accept: 'application/json', Connection: 'close' },
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { data += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('HTTP read timeout'));
    });
  });
}

async function testProxyProfile(proxy, sessionSalt = '') {
  const started = Date.now();
  const creds = buildEffectiveProxyCredentials(proxy, sessionSalt || `t_${Date.now().toString(36)}`);
  try {
    const res = await httpsGetViaProxy(proxy, 'https://api.ipify.org?format=json', creds, 15000);
    const latencyMs = Math.max(1, Date.now() - started);
    if (res.status >= 200 && res.status < 300) {
      const parsed = JSON.parse(res.body);
      if (parsed && parsed.ip) {
        return {
          status: 'REACHABLE',
          latencyMs,
          exitIp: String(parsed.ip).trim(),
          message: `Tunnel OK (${parsed.ip} · ${latencyMs}ms)`,
        };
      }
    }
    return { status: 'PROTOCOL_ERROR', latencyMs: null, exitIp: '', message: `Unexpected status ${res.status}` };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    const status = msg.includes('407') || msg.toLowerCase().includes('auth')
      ? 'AUTH_FAILED'
      : msg.toLowerCase().includes('timeout')
        ? 'TIMEOUT'
        : msg.toLowerCase().includes('econnrefused')
          ? 'CONNECTION_REFUSED'
          : 'PROTOCOL_ERROR';
    return { status, latencyMs: null, exitIp: '', message: msg.slice(0, 140) };
  }
}

async function verifyExitIpAndRegion(proxy, sessionId, timeoutMs = 18000) {
  const creds = buildEffectiveProxyCredentials(proxy, sessionId);
  const res = await httpsGetViaProxy(proxy, 'https://ipwho.is/', creds, timeoutMs);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`IP verify HTTP ${res.status}`);
  }
  const info = JSON.parse(res.body);
  if (!info || !info.ip || info.success === false) {
    throw new Error(info && info.message ? info.message : 'Failed to resolve exit IP');
  }
  const exitIp = String(info.ip).trim();
  if (isPrivateOrLocalIp(exitIp)) {
    throw new Error(`Rejected private or local exit IP: ${exitIp}`);
  }
  const cc = String(info.country_code || proxy.country || 'US').toUpperCase();
  const reg = REGION_CATALOG[cc] || REGION_CATALOG.US;
  const latNum = Number(info.latitude);
  const lonNum = Number(info.longitude);
  return {
    exitIp,
    countryCode: cc,
    city: String(info.city || proxy.city || ''),
    timezone: (info.timezone && info.timezone.id) ? String(info.timezone.id) : reg.timezone,
    locale: reg.locale,
    lat: Number.isFinite(latNum) && info.latitude !== null && info.latitude !== '' ? latNum : reg.lat,
    lon: Number.isFinite(lonNum) && info.longitude !== null && info.longitude !== '' ? lonNum : reg.lon,
    username: creds.username,
    password: creds.password,
  };
}

function isBlockedExfiltrationUrl(urlStr, isProxyMode = false) {
  const raw = String(urlStr || '').trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (lower.startsWith('file://') || lower.startsWith('content://')) {
    return true;
  }
  if (lower.includes('proxy_password=') || lower.includes('keystore_secret=')) {
    return true;
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return parsed.protocol === 'file:' || parsed.protocol === 'content:';
  }
  const host = String(parsed.hostname || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.local') || host === '169.254.169.254' || host === 'metadata.google.internal') {
    return true;
  }
  if (isProxyMode && (net.isIP(host) !== 0 || isPrivateOrLocalIp(host))) {
    // Block RFC1918/loopback/link-local targets when proxied so web pages cannot probe local LAN
    if (isPrivateOrLocalIp(host)) return true;
  }
  return false;
}

async function fetchServerFreeProxies() {
  return new Promise((resolve, reject) => {
    const req = https.get(SERVER_FREE_PROXY_URL, { timeout: 15000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          const arr = Array.isArray(json.working) ? json.working : (Array.isArray(json.proxies) ? json.proxies : []);
          const normalized = arr
            .filter((x) => x && x.host && Number(x.port) > 0)
            .map((x) => ({
              host: String(x.host).trim(),
              port: Number(x.port),
              protocol: String(x.protocol || x.type || 'HTTP').toUpperCase(),
              username: String(x.username || ''),
              password: String(x.password || ''),
              country: String(x.country || x.country_code || '').toUpperCase(),
              city: String(x.city || ''),
              latencyMs: Number(x.latencyMs || x.latency_ms || 0) || null,
              exitIp: String(x.exitIp || x.ip || x.host),
              label: String(x.label || `${x.country || 'FREE'} ${x.host}:${x.port}`),
            }));
          resolve(normalized);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Server free proxy fetch timed out')));
  });
}

function getPoolKeyForProxy(proxy) {
  if (proxy.section === 'OTHER_IP') return `OTHER_IP:${proxy.folderName || 'Other IP'}`;
  return proxy.section || 'MY_FIXED';
}

/**
 * Turns selected pools into an interleaved round-robin schedule so parallel tabs and sequential
 * cycles mix across ticked pools (e.g. Fixed, Rotating, Fixed, Rotating...) instead of exhausting one first.
 */
function buildMixedPoolCandidates(allProxies, routingConfig, targetSiteUrl, store, now = Date.now()) {
  const {
    mode = 'AUTO', // AUTO | DIRECT
    singleProxyId = null,
    allowMyRotating = true,
    allowMyFixed = true,
    allowFree = false,
    allowedOtherFolders = [],
    allowedFreeCountries = [],
  } = routingConfig || {};

  const freeCountrySet = Array.isArray(allowedFreeCountries) && allowedFreeCountries.length
    ? new Set(allowedFreeCountries.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))
    : null;

  if (mode === 'DIRECT') return { mode: 'DIRECT', ordered: [], allExhausted: false };
  if (mode === 'VPN') {
    return {
      mode: 'PROXY',
      ordered: [],
      allExhausted: true,
      reason: 'VPN Engine is PENDING — fail-closed to prevent own-IP leak.',
    };
  }

  if (singleProxyId) {
    const one = allProxies.find((p) => p.id === singleProxyId && p.enabled);
    if (!one) return { mode: 'PROXY', ordered: [], allExhausted: true, reason: 'Selected proxy missing or disabled' };
    if (one.section !== 'MY_ROTATING') {
      const rem = store.getIpCooldownRemainingMs(one.lastExitIp || one.host, targetSiteUrl, now);
      if (rem > 0) {
        return { mode: 'PROXY', ordered: [], allExhausted: true, reason: `Proxy resting on ${normalizeSiteDomain(targetSiteUrl)} for ${Math.ceil(rem / 60000)}m` };
      }
    }
    return { mode: 'PROXY', ordered: [one], allExhausted: false };
  }

  const buckets = new Map();
  for (const p of allProxies) {
    if (!p.enabled) continue;
    const isRotating = p.section === 'MY_ROTATING';
    if (p.section === 'MY_ROTATING' && !allowMyRotating) continue;
    if (p.section === 'MY_FIXED' && !allowMyFixed) continue;
    if (p.section === 'FREE' && (!allowFree || p.lastTestStatus === 'BLACKLISTED')) continue;
    if (p.section === 'FREE' && freeCountrySet && !freeCountrySet.has(String(p.country || p.countryCode || '').trim().toUpperCase())) continue;
    if (p.section === 'OTHER_IP' && !allowedOtherFolders.includes(p.folderName || 'Other IP')) continue;
    if (p.section === 'FREE' && p.lastTestStatus !== 'REACHABLE' && p.lastTestStatus !== 'UNTESTED') continue;
    if (store.isProxyRestingForSite(p.id, targetSiteUrl, now)) continue;
    if (!isRotating) {
      const ipKey = p.lastExitIp || p.host;
      if (store.getIpCooldownRemainingMs(ipKey, targetSiteUrl, now) > 0) continue;
    }
    const key = getPoolKeyForProxy(p);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(p);
  }

  // Round-robin interleave across active pools
  const keys = Array.from(buckets.keys());
  const ordered = [];
  let cursor = 0;
  while (true) {
    let pushedAny = false;
    for (const k of keys) {
      const list = buckets.get(k);
      if (cursor < list.length) {
        ordered.push(list[cursor]);
        pushedAny = true;
      } else if (k === 'MY_ROTATING' && list.length > 0 && ordered.length < 40) {
        // Rotating gateways provide unlimited distinct sessions
        ordered.push(list[cursor % list.length]);
        pushedAny = true;
      }
    }
    if (!pushedAny || ordered.length >= 60) break;
    cursor += 1;
  }

  return {
    mode: 'PROXY',
    ordered,
    allExhausted: ordered.length === 0,
    reason: ordered.length === 0 ? 'All selected proxies are resting or in 24h cooldown for this site' : '',
  };
}

async function checkCandidatesWithRetry(candidates, { maxRounds = 3, onProgress = () => {}, isStopped = () => false } = {}) {
  const seenIds = new Set();
  const unique = [];
  for (const c of candidates || []) {
    if (c && c.id && !seenIds.has(c.id)) {
      seenIds.add(c.id);
      unique.push(c);
    }
  }
  if (!unique.length) return { working: [], failedLabels: [] };

  const workingMap = new Map();
  let pending = unique.slice(0, 12); // Cap pre-start check cleanly to avoid long delays on huge lists
  const lastFailReason = new Map();

  for (let round = 1; round <= maxRounds && pending.length > 0 && !isStopped(); round++) {
    onProgress(`Checking ${pending.length} proxy profile(s) before start (round ${round}/${maxRounds})...`);
    const nextRetry = [];
    const batchSize = 4;
    for (let i = 0; i < pending.length && !isStopped(); i += batchSize) {
      const slice = pending.slice(i, i + batchSize);
      await Promise.all(slice.map(async (cand) => {
        const salt = `pre_${round}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
        const res = await testProxyProfile(cand, salt);
        if (res && res.status === 'REACHABLE') {
          workingMap.set(cand.id, cand);
        } else {
          const reason = (res && (res.status || res.message)) || 'TIMEOUT';
          lastFailReason.set(cand.id, `${cand.profileName || cand.host} (${reason})`);
          if (cand.section === 'MY_ROTATING' || String(reason).includes('TIMEOUT')) {
            nextRetry.push(cand);
          }
        }
      }));
    }
    pending = nextRetry;
    if (pending.length > 0 && round < maxRounds && !isStopped()) {
      await new Promise((r) => setTimeout(r, 1300));
    }
  }

  const working = unique.filter((c) => workingMap.has(c.id));
  const failedLabels = unique
    .filter((c) => !workingMap.has(c.id))
    .map((c) => lastFailReason.get(c.id) || c.profileName || c.host);

  return { working, failedLabels };
}

module.exports = {
  SERVER_FREE_PROXY_URL,
  buildRotatingUsername,
  buildEffectiveProxyCredentials,
  testProxyProfile,
  verifyExitIpAndRegion,
  checkCandidatesWithRetry,
  isBlockedExfiltrationUrl,
  fetchServerFreeProxies,
  buildMixedPoolCandidates,
  getPoolKeyForProxy,
};
