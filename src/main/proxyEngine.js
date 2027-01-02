'use strict';

const net = require('net');
const tls = require('tls');
const https = require('https');
const { REGION_CATALOG, isPrivateOrLocalIp } = require('../shared/presets');
const { normalizeSiteDomain } = require('./storage');

const SERVER_FREE_PROXY_URL = 'https://orbital.surajitunseen.in/freeproxy-api.php';

function isProxy001Host(host) {
  return String(host || '').trim().toLowerCase().endsWith('proxy001.com');
}

function isEvomiHost(host) {
  const clean = String(host || '').trim().toLowerCase();
  return clean === 'evomi.com' || clean.endsWith('.evomi.com');
}

function substituteSessionPlaceholders(template, { baseUsername = '', sessionId = '', countryCode = '', stickyMinutes = 60 } = {}) {
  const cleanCountry = String(countryCode || '').trim();
  const safeMins = String(Math.max(1, Math.min(1440, Number(stickyMinutes || 60) || 60)));
  return String(template || '')
    .replace(/\{username\}/gi, String(baseUsername || '').trim())
    .replace(/\{sessionId\}/gi, String(sessionId || ''))
    .replace(/\{session\}/gi, String(sessionId || ''))
    .replace(/\{rand\}/gi, String(sessionId || ''))
    .replace(/\{country\}/g, cleanCountry.toLowerCase())
    .replace(/\{COUNTRY\}/g, cleanCountry.toUpperCase())
    .replace(/\{minutes\}/gi, safeMins);
}

function buildRotatingUsername(username, sessionId) {
  const base = String(username || '');
  if (!base) return '';
  if (/\{(?:sessionId|session|rand)\}/i.test(base)) {
    return base
      .replace(/\{sessionId\}/gi, sessionId)
      .replace(/\{session\}/gi, sessionId)
      .replace(/\{rand\}/gi, sessionId);
  }
  if (base.includes('_session-')) return base;
  return base;
}

function buildEffectiveProxyCredentials(proxy = {}, sessionId = '') {
  const baseUsername = String(proxy.username || '').trim();
  const basePassword = String(proxy.password || '');
  const sessionTemplate = String(proxy.sessionUsernameTemplate || '').trim();
  const countryCode = String(proxy.country || '').trim();
  const stickyMinutes = Math.max(1, Math.min(1440, Number(proxy.stickyDurationMinutes || 60) || 60));
  const extraAuthParams = String(proxy.extraAuthParams || '').trim();
  const cleanHost = String(proxy.host || '').trim().toLowerCase();
  const cleanSession = String(sessionId || '').trim();

  let username = '';
  if (isProxy001Host(cleanHost)) {
    if (baseUsername && !baseUsername.toLowerCase().includes('_custom_zone_') && countryCode.length === 2) {
      username = `${baseUsername}_custom_zone_${countryCode.toUpperCase()}`;
    } else {
      username = baseUsername;
    }
  } else if (sessionTemplate) {
    username = substituteSessionPlaceholders(sessionTemplate, {
      baseUsername,
      sessionId: cleanSession,
      countryCode,
      stickyMinutes,
    });
  } else {
    username = substituteSessionPlaceholders(buildRotatingUsername(baseUsername, cleanSession), {
      baseUsername,
      sessionId: cleanSession,
      countryCode,
      stickyMinutes,
    });
  }

  if (extraAuthParams && !isEvomiHost(cleanHost)) {
    username = username ? `${username}${extraAuthParams}` : extraAuthParams;
  }

  let password = substituteSessionPlaceholders(basePassword, {
    baseUsername,
    sessionId: cleanSession,
    countryCode,
    stickyMinutes,
  });

  if (isEvomiHost(cleanHost) && password && !/\{(?:sessionId|session|rand)\}/i.test(baseUsername + basePassword) && !/_session-/i.test(basePassword)) {
    const cleanBasePwd = password
      .replace(/_country-[a-z]{2}(_session-[a-z0-9]+)?(_lifetime-\d+)?$/i, '')
      .replace(/_session-[a-z0-9]+(_lifetime-\d+)?$/i, '');
    const cc = countryCode.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    const evomiSess = cleanSession.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).padEnd(6, '0');
    password = `${cleanBasePwd}${cc.length === 2 ? `_country-${cc}` : ''}_session-${evomiSess}_lifetime-${stickyMinutes}`;
  }

  return { username, password };
}

function isRotatingProxyProfile(proxy) {
  if (!proxy) return false;
  if (proxy.section === 'MY_ROTATING' || proxy.rotationPolicy === 'PER_SESSION') return true;
  const combined = `${proxy.sessionUsernameTemplate || ''} ${proxy.username || ''} ${proxy.password || ''}`;
  return /\{(?:sessionId|session|rand)\}/i.test(combined);
}

function parseHttpStatusCode(statusLine) {
  const m = String(statusLine || '').match(/HTTP\/\d(?:\.\d)?\s+(\d{3})/i);
  return m ? Number(m[1]) : 0;
}

function getFallbackProtocols(primaryProto) {
  const upper = String(primaryProto || 'HTTP').toUpperCase();
  if (upper === 'HTTPS') return ['HTTP', 'SOCKS5', 'SOCKS4'];
  if (upper === 'HTTP') return ['SOCKS5', 'HTTPS', 'SOCKS4'];
  if (upper === 'SOCKS5') return ['HTTP', 'HTTPS', 'SOCKS4'];
  if (upper === 'SOCKS4') return ['SOCKS5', 'HTTP'];
  return ['HTTP', 'SOCKS5', 'HTTPS', 'SOCKS4'];
}

function parseExitIpFromResponse(body) {
  const raw = String(body || '').trim();
  if (!raw) return '';
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      const candidate = String((parsed && (parsed.ip || parsed.query || parsed.origin)) || '').trim();
      if (net.isIP(candidate) !== 0) return candidate;
    } catch {}
  }
  const firstToken = raw.split(/[\s,;]+/)[0].trim();
  if (net.isIP(firstToken) !== 0) return firstToken;
  return '';
}

function tlsConnectOptions(rawSocket, targetHost, rejectUnauthorized = false) {
  const cleanHost = String(targetHost || '').trim();
  const opts = {
    socket: rawSocket,
    rejectUnauthorized,
  };
  // Node.js throws ERR_INVALID_ARG_VALUE if servername is an IP literal!
  if (cleanHost && net.isIP(cleanHost) === 0) {
    opts.servername = cleanHost;
  }
  return opts;
}

function withHardTimeout(promise, ms, label = 'Proxy operation timed out') {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} (${ms}ms)`));
    }, ms);
    Promise.resolve(promise).then(
      (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function openTunnelSocket(proxy, targetHost, targetPort, creds, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(proxy.host || '').trim();
    const cleanPort = Number(proxy.port);
    if (!cleanHost || !Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
      return reject(new Error('Invalid proxy host or port'));
    }
    const raw = net.createConnection({
      host: cleanHost,
      port: cleanPort,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 300,
    });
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
      try {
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

          const onSocksData = (chunk) => {
            try {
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
                const atyp = buf[3];
                let replyLen = 10;
                if (atyp === 0x01) replyLen = 10;
                else if (atyp === 0x03) {
                  if (buf.length < 5) return;
                  replyLen = 7 + buf[4];
                } else if (atyp === 0x04) {
                  replyLen = 22;
                }
                if (buf.length < replyLen) return;
                const extra = buf.subarray(replyLen);
                settled = true;
                raw.removeListener('data', onSocksData);
                raw.removeListener('error', fail);
                raw.setTimeout(0);
                if (extra.length > 0) raw.unshift(extra);
                resolve(raw);
              }
            } catch (e) {
              fail(e);
            }
          };
          raw.on('data', onSocksData);
          raw.write(hello);
          return;
        }

        if (protocol === 'SOCKS4') {
          const userBuf = Buffer.from(String(creds.username || '').trim(), 'ascii');
          const hostBuf = Buffer.from(String(targetHost || '').trim(), 'ascii');
          // SOCKS4a remote DNS: VN=4, CD=1, PORT, DSTIP=0.0.0.1, USERID, 0x00, HOSTNAME, 0x00
          const pkt = Buffer.alloc(10 + userBuf.length + hostBuf.length);
          let off = 0;
          pkt[off++] = 0x04;
          pkt[off++] = 0x01;
          pkt.writeUInt16BE(targetPort, off); off += 2;
          pkt[off++] = 0x00; pkt[off++] = 0x00; pkt[off++] = 0x00; pkt[off++] = 0x01;
          userBuf.copy(pkt, off); off += userBuf.length;
          pkt[off++] = 0x00;
          hostBuf.copy(pkt, off); off += hostBuf.length;
          pkt[off++] = 0x00;

          let s4Buf = Buffer.alloc(0);
          const onSocks4Data = (chunk) => {
            try {
              s4Buf = Buffer.concat([s4Buf, chunk]);
              if (s4Buf.length < 8) return;
              raw.removeListener('data', onSocks4Data);
              if (s4Buf[1] !== 0x5A) {
                return fail(new Error(`SOCKS4a CONNECT rejected code=0x${s4Buf[1].toString(16)}`));
              }
              const extra = s4Buf.subarray(8);
              settled = true;
              raw.removeListener('error', fail);
              raw.setTimeout(0);
              if (extra.length > 0) raw.unshift(extra);
              resolve(raw);
            } catch (e) {
              fail(e);
            }
          };
          raw.on('data', onSocks4Data);
          raw.write(pkt);
          return;
        }

        const transport = protocol === 'HTTPS'
          ? tls.connect({ ...tlsConnectOptions(raw, cleanHost, false), host: cleanHost })
          : raw;

        const failTransport = (err) => {
          if (settled) return;
          settled = true;
          try { transport.destroy(); } catch {}
          try { raw.destroy(); } catch {}
          reject(err);
        };

        const onTransportReady = () => {
          try {
            const authLine = creds.username || creds.password
              ? `Proxy-Authorization: Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}\r\n`
              : '';
            let respBuf = Buffer.alloc(0);
            const onData = (chunk) => {
              try {
                respBuf = Buffer.concat([respBuf, chunk]);
                // Fast-exit (< 5ms) if server responded with binary SOCKS5/SOCKS4/TLS bytes instead of HTTP headers!
                if (respBuf.length > 0 && respBuf[0] !== 0x48 /* 'H' */) {
                  transport.removeListener('data', onData);
                  return failTransport(new Error(`Non-HTTP response byte 0x${respBuf[0].toString(16)} (likely SOCKS5/SOCKS4)`));
                }
                const endIdx = respBuf.indexOf('\r\n\r\n');
                if (endIdx < 0) {
                  if (respBuf.length > 16384) failTransport(new Error('CONNECT response too large'));
                  return;
                }
                transport.removeListener('data', onData);
                const headerText = respBuf.subarray(0, endIdx).toString('latin1');
                const extra = respBuf.subarray(endIdx + 4);
                const crlfIdx = headerText.indexOf('\r\n');
                const statusLine = crlfIdx >= 0 ? headerText.slice(0, crlfIdx) : headerText;
                const code = parseHttpStatusCode(statusLine);
                if (code === 407) return failTransport(new Error('HTTP 407 Proxy Auth Failed'));
                if (code < 200 || code >= 300) return failTransport(new Error(`CONNECT failed: ${statusLine}`));
                settled = true;
                transport.removeListener('error', failTransport);
                transport.setTimeout(0);
                if (extra.length > 0) transport.unshift(extra);
                resolve(transport);
              } catch (e) {
                failTransport(e);
              }
            };
            transport.on('error', failTransport);
            transport.on('data', onData);
            transport.write(
              `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authLine}Proxy-Connection: keep-alive\r\n\r\n`,
            );
          } catch (e) {
            failTransport(e);
          }
        };

        if (protocol === 'HTTPS') {
          transport.setTimeout(timeoutMs, () => failTransport(new Error(`HTTPS proxy TLS timeout after ${timeoutMs}ms`)));
          transport.on('error', failTransport);
          transport.once('secureConnect', onTransportReady);
        } else {
          onTransportReady();
        }
      } catch (e) {
        fail(e);
      }
    });
  });
}

async function httpsGetViaProxy(proxy, urlStr, creds, timeoutMs = 20000) {
  const u = new URL(urlStr);
  const port = Number(u.port) || 443;
  const tunnel = await openTunnelSocket(proxy, u.hostname, port, creds, timeoutMs);

  // CRITICAL: Wrap the connected proxy tunnel in TLS before handing it to https.get!
  // Passing a raw net.Socket directly via createConnection causes Node https.get to send
  // plaintext HTTP onto port 443 (triggering Cloudflare/origin HTTP 400).
  const tlsSocket = await new Promise((resolve, reject) => {
    let settled = false;
    const sock = tls.connect({
      socket: tunnel,
      servername: u.hostname,
      rejectUnauthorized: true,
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      try { tunnel.destroy(); } catch {}
      reject(new Error(`TLS handshake timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    sock.once('secureConnect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tunnel.destroy(); } catch {}
      reject(err);
    });
  });

  return new Promise((resolve, reject) => {
    const req = https.get(
      {
        host: u.hostname,
        port,
        path: u.pathname + u.search,
        createConnection: () => tlsSocket,
        servername: u.hostname,
        agent: false,
        headers: {
          Host: u.host,
          'User-Agent': 'curl/8.5.0',
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
          Connection: 'close',
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { data += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on('error', (err) => {
      try { tlsSocket.destroy(); } catch {}
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy(new Error('HTTP read timeout'));
    });
  });
}

function classifyProxyError(err) {
  const msg = String(err && err.message ? err.message : err);
  const lower = msg.toLowerCase();
  const status = msg.includes('407') || lower.includes('auth')
    ? 'AUTH_FAILED'
    : lower.includes('timeout')
      ? 'TIMEOUT'
      : lower.includes('econnrefused')
        ? 'CONNECTION_REFUSED'
        : 'PROTOCOL_ERROR';
  return { status, message: msg.slice(0, 140) };
}

const IP_PROBE_URLS = [
  'https://api.ipify.org?format=json',
  'https://checkip.amazonaws.com/',
  'https://icanhazip.com/',
];

async function probeHandshakeFast(proxy, proto, creds, started) {
  const probeProxy = { ...proxy, protocol: proto };
  const tunnel = await openTunnelSocket(probeProxy, 'api.ipify.org', 443, creds, 9000);
  try { tunnel.destroy(); } catch {}
  return { proto, handshakeMs: Math.max(1, Date.now() - started) };
}

async function enrichProtocolWithGeo(proxy, proto, creds, handshakeMs) {
  const probeProxy = { ...proxy, protocol: proto };
  let exitIp = '';
  let detectedCountry = String(proxy.country || '').trim().toUpperCase();
  let detectedCity = String(proxy.city || '').trim();

  try {
    const geoRes = await httpsGetViaProxy(probeProxy, 'https://ipwho.is/', creds, 5000);
    if (geoRes.status >= 200 && geoRes.status < 300) {
      const gj = JSON.parse(geoRes.body);
      if (gj && gj.ip && gj.success !== false) {
        exitIp = String(gj.ip).trim();
        const cc = String(gj.country_code || gj.countryCode || '').trim().toUpperCase();
        if (cc.length === 2) detectedCountry = cc;
        if (gj.city) detectedCity = String(gj.city).trim();
      }
    }
  } catch {}

  if (!exitIp) {
    try {
      const ipRes = await httpsGetViaProxy(probeProxy, 'https://api.ipify.org?format=json', creds, 4500);
      if (ipRes.status >= 200 && ipRes.status < 300) {
        exitIp = parseExitIpFromResponse(ipRes.body);
      }
    } catch {}
  }

  return {
    status: 'REACHABLE',
    latencyMs: handshakeMs,
    exitIp,
    country: detectedCountry,
    city: detectedCity,
    detectedProtocol: proto,
    message: exitIp
      ? `Tunnel OK (${exitIp}${detectedCountry ? ` · ${detectedCountry}` : ''} · ${proto} · ${handshakeMs}ms)`
      : `Tunnel OK (${proto}${detectedCountry ? ` · ${detectedCountry}` : ''} · ${handshakeMs}ms)`,
  };
}

function buildFriendlyProxyError(status, rawMessage) {
  const msg = String(rawMessage || '');
  if (status === 'AUTH_FAILED') {
    return 'Username ya Password galat hai (HTTP 407 / Auth Failed). Credentials check karo.';
  }
  if (status === 'CONNECTION_REFUSED') {
    return 'Proxy server/port band hai ya reachable nahi (Connection Refused). Host aur Port check karo.';
  }
  if (status === 'TIMEOUT') {
    return 'Proxy timeout — jawab nahi mila. Agar IP-whitelisted (StormProxies) hai toh apni PC ki IP whitelist check karo.';
  }
  if (msg.includes('CONNECT failed')) {
    return `Proxy ne tunnel reject kiya (${msg}).`;
  }
  return `Proxy connect nahi ho paayi (${msg || status}).`;
}

async function testProxyProfile(proxy, sessionSalt = '') {
  const started = Date.now();
  const cleanSalt = String(sessionSalt || '').replace(/[^a-zA-Z0-9]/g, '') || `t${Date.now().toString(36)}`;
  const creds = buildEffectiveProxyCredentials(proxy, cleanSalt);
  const rawProto = String(proxy.protocol || 'AUTO').toUpperCase();
  const isAuto = rawProto === 'AUTO' || Boolean(proxy.autoDetectProtocol);
  // Stagger SOCKS5 right behind HTTP (160ms), HTTPS (320ms), and SOCKS4 (480ms) in PARALLEL so pure SOCKS5
  // (e.g. Fusion) or SOCKS4 never waits behind dead HTTP/HTTPS timeouts!
  const protoList = isAuto ? ['HTTP', 'SOCKS5', 'HTTPS', 'SOCKS4'] : [rawProto, ...getFallbackProtocols(rawProto)];

  const runProbe = async () => {
    if (isAuto) {
      let authOrRefusedError = null;
      let firstError = null;
      try {
        const winner = await Promise.any(
          protoList.map((tryProto, idx) => (async () => {
            if (idx > 0) await new Promise((r) => setTimeout(r, idx * 180));
            return await probeHandshakeFast(proxy, tryProto, creds, started);
          })()),
        );
        return await enrichProtocolWithGeo(proxy, winner.proto, creds, winner.handshakeMs);
      } catch (aggErr) {
        const list = (aggErr && Array.isArray(aggErr.errors)) ? aggErr.errors : [aggErr];
        for (const e of list) {
          const cls = classifyProxyError(e);
          if (!firstError) firstError = cls;
          if (!authOrRefusedError && (cls.status === 'AUTH_FAILED' || cls.status === 'CONNECTION_REFUSED')) {
            authOrRefusedError = cls;
          }
        }
        const chosen = authOrRefusedError || firstError || { status: 'PROTOCOL_ERROR', message: 'HTTP/SOCKS5/HTTPS sab fail ho gaye' };
        return {
          status: chosen.status,
          latencyMs: null,
          exitIp: '',
          country: '',
          city: '',
          message: chosen.message,
          friendlyError: buildFriendlyProxyError(chosen.status, chosen.message),
        };
      }
    }

    let primaryResult = null;
    try {
      const winner = await probeHandshakeFast(proxy, protoList[0], creds, started);
      return await enrichProtocolWithGeo(proxy, winner.proto, creds, winner.handshakeMs);
    } catch (err) {
      const cls = classifyProxyError(err);
      primaryResult = {
        status: cls.status,
        latencyMs: null,
        exitIp: '',
        country: '',
        city: '',
        message: cls.message,
        friendlyError: buildFriendlyProxyError(cls.status, cls.message),
      };
      if (cls.status === 'AUTH_FAILED' || cls.status === 'CONNECTION_REFUSED') {
        return primaryResult;
      }
    }

    const fbProtos = protoList.slice(1);
    if (fbProtos.length) {
      try {
        const winner = await Promise.any(
          fbProtos.map((fbProto, idx) => (async () => {
            if (idx > 0) await new Promise((r) => setTimeout(r, idx * 150));
            return await probeHandshakeFast(proxy, fbProto, creds, started);
          })()),
        );
        const enriched = await enrichProtocolWithGeo(proxy, winner.proto, creds, winner.handshakeMs);
        return {
          ...enriched,
          detectedProtocol: winner.proto,
          message: enriched.message.includes(winner.proto) ? enriched.message : `${enriched.message} [Auto: ${winner.proto}]`,
        };
      } catch {}
    }

    return primaryResult;
  };

  try {
    return await withHardTimeout(runProbe(), 20000, 'Proxy test timeout');
  } catch (err) {
    const cls = classifyProxyError(err);
    return {
      status: cls.status,
      latencyMs: null,
      exitIp: '',
      country: '',
      city: '',
      message: cls.message,
      friendlyError: buildFriendlyProxyError(cls.status, cls.message),
    };
  }
}

function formatVerifyFailureReason(err, endpointChain = 'ipwho.is -> api.ipify.org -> ipapi.co', attempts = []) {
  const raw = String((err && err.message) || err || '').trim();
  const lower = raw.toLowerCase();
  const attemptNote = Array.isArray(attempts) && attempts.length ? ` [${attempts.join(' | ')}]` : '';
  if (raw.includes('407') || lower.includes('auth rejected') || lower.includes('authentication failed')) {
    return `Exit IP verify failed: auth rejected (407 / invalid credentials)${attemptNote}`;
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return `Exit IP verify failed: ${raw}${attemptNote}`;
  }
  if (raw) {
    return raw.startsWith('Exit IP verify failed')
      ? `${raw}${attemptNote}`
      : `Exit IP verify failed: ${raw}${attemptNote}`;
  }
  return `Exit IP verify failed: ${endpointChain} unreachable through proxy${attemptNote}`;
}

async function verifyExitIpAndRegion(proxy, sessionId, timeoutMs = 22000) {
  const verifyStartedAt = Date.now();
  const creds = buildEffectiveProxyCredentials(proxy, sessionId);
  const primaryProto = String(proxy.protocol || 'HTTP').toUpperCase();
  const tryProtos = [primaryProto, ...getFallbackProtocols(primaryProto)];
  let lastError = null;
  const attemptErrors = [];

  for (const proto of tryProtos) {
    const probeProxy = { ...proxy, protocol: proto };
    try {
      // Fallback endpoints in order: ipwho.is -> api.ipify.org?format=json -> ipapi.co/json/ -> remaining probes
      let info = null;
      let usedEndpoint = '';
      try {
        const res = await httpsGetViaProxy(probeProxy, 'https://ipwho.is/', creds, timeoutMs);
        if (res.status >= 200 && res.status < 300) {
          const j = JSON.parse(res.body);
          if (j && j.ip && j.success !== false) {
            usedEndpoint = 'ipwho.is';
            info = {
              ip: j.ip,
              cc: j.country_code,
              city: j.city,
              tz: j.timezone && j.timezone.id,
              lat: j.latitude,
              lon: j.longitude,
            };
          } else {
            attemptErrors.push(`ipwho.is: ${(j && j.message) || 'invalid IP response'}`);
          }
        } else {
          attemptErrors.push(`ipwho.is: HTTP ${res.status}`);
          if (res.status === 407) throw new Error('HTTP 407 Proxy Authentication Failed');
        }
      } catch (e1) {
        lastError = e1;
        attemptErrors.push(`ipwho.is: ${(e1 && e1.message) || 'error'}`);
        if (classifyProxyError(e1).status === 'AUTH_FAILED' || classifyProxyError(e1).status === 'CONNECTION_REFUSED') {
          throw e1;
        }
      }

      if (!info) {
        try {
          const resIpify = await httpsGetViaProxy(probeProxy, 'https://api.ipify.org?format=json', creds, timeoutMs);
          if (resIpify.status >= 200 && resIpify.status < 300) {
            const rawIp = parseExitIpFromResponse(resIpify.body);
            if (rawIp) {
              usedEndpoint = 'api.ipify.org';
              info = { ip: rawIp, cc: proxy.country || 'US' };
            } else {
              attemptErrors.push('api.ipify.org: invalid IP response');
            }
          } else {
            attemptErrors.push(`api.ipify.org: HTTP ${resIpify.status}`);
            if (resIpify.status === 407) throw new Error('HTTP 407 Proxy Authentication Failed');
          }
        } catch (eIpify) {
          lastError = eIpify;
          attemptErrors.push(`api.ipify.org: ${(eIpify && eIpify.message) || 'error'}`);
          if (classifyProxyError(eIpify).status === 'AUTH_FAILED' || classifyProxyError(eIpify).status === 'CONNECTION_REFUSED') {
            throw eIpify;
          }
        }
      }

      if (!info) {
        try {
          const res2 = await httpsGetViaProxy(probeProxy, 'https://ipapi.co/json/', creds, timeoutMs);
          if (res2.status >= 200 && res2.status < 300) {
            const j2 = JSON.parse(res2.body);
            if (j2 && j2.ip && !j2.error) {
              usedEndpoint = 'ipapi.co';
              info = {
                ip: j2.ip,
                cc: j2.country_code,
                city: j2.city,
                tz: j2.timezone,
                lat: j2.latitude,
                lon: j2.longitude,
              };
            } else {
              attemptErrors.push(`ipapi.co: ${(j2 && (j2.reason || j2.message)) || 'invalid IP response'}`);
            }
          } else {
            attemptErrors.push(`ipapi.co: HTTP ${res2.status}`);
          }
        } catch (e2) {
          lastError = e2;
          attemptErrors.push(`ipapi.co: ${(e2 && e2.message) || 'error'}`);
        }
      }

      if (!info) {
        for (const ipUrl of IP_PROBE_URLS.slice(1)) {
          try {
            const res3 = await httpsGetViaProxy(probeProxy, ipUrl, creds, timeoutMs);
            if (res3.status >= 200 && res3.status < 300) {
              const rawIp = parseExitIpFromResponse(res3.body);
              if (rawIp) {
                usedEndpoint = new URL(ipUrl).hostname;
                info = { ip: rawIp, cc: proxy.country || 'US' };
                break;
              }
            }
          } catch (e3) {
            lastError = e3;
          }
        }
      }

      if (!info || !info.ip) {
        throw new Error(formatVerifyFailureReason(lastError, 'ipwho.is -> api.ipify.org -> ipapi.co', attemptErrors.slice(-3)));
      }

      const exitIp = String(info.ip).trim();
      if (isPrivateOrLocalIp(exitIp)) {
        throw new Error(`Rejected private or local exit IP: ${exitIp}`);
      }
      const cc = String(info.cc || proxy.country || 'US').toUpperCase();
      const reg = REGION_CATALOG[cc] || REGION_CATALOG.US;
      const latNum = Number(info.lat);
      const lonNum = Number(info.lon);
      return {
        exitIp,
        countryCode: cc,
        city: String(info.city || proxy.city || ''),
        timezone: info.tz ? String(info.tz) : reg.timezone,
        locale: reg.locale,
        lat: Number.isFinite(latNum) && info.lat !== null && info.lat !== '' ? latNum : reg.lat,
        lon: Number.isFinite(lonNum) && info.lon !== null && info.lon !== '' ? lonNum : reg.lon,
        username: creds.username,
        password: creds.password,
        verifyEndpoint: usedEndpoint || 'ipwho.is',
        verifyMs: Math.max(1, Date.now() - verifyStartedAt),
        detectedProtocol: proto !== primaryProto ? proto : undefined,
      };
    } catch (err) {
      lastError = err;
      const cls = classifyProxyError(err);
      if (cls.status === 'AUTH_FAILED' || cls.status === 'CONNECTION_REFUSED' || String(err.message || '').includes('Rejected private')) {
        throw new Error(formatVerifyFailureReason(err, 'ipwho.is -> api.ipify.org -> ipapi.co'));
      }
    }
  }

  throw new Error(formatVerifyFailureReason(lastError, 'ipwho.is -> api.ipify.org -> ipapi.co', attemptErrors.slice(-3)));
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
    const isRotating = isRotatingProxyProfile(p);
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
        const randHex = Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, '') || '0a1b';
        const salt = `pre${round}${Date.now().toString(36)}${randHex}`;
        const res = await testProxyProfile(cand, salt);
        if (res && res.status === 'REACHABLE') {
          workingMap.set(cand.id, cand);
        } else {
          const reason = (res && (res.status || res.message)) || 'TIMEOUT';
          lastFailReason.set(cand.id, `${cand.profileName || cand.host} (${reason})`);
          if (isRotatingProxyProfile(cand) || String(reason).includes('TIMEOUT')) {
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
  isRotatingProxyProfile,
  openTunnelSocket,
  httpsGetViaProxy,
  parseExitIpFromResponse,
  getFallbackProtocols,
  testProxyProfile,
  formatVerifyFailureReason,
  verifyExitIpAndRegion,
  checkCandidatesWithRetry,
  isBlockedExfiltrationUrl,
  fetchServerFreeProxies,
  buildMixedPoolCandidates,
  getPoolKeyForProxy,
};
