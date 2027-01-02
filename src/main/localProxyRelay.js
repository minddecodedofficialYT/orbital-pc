'use strict';

const net = require('net');
const tls = require('tls');
const { openTunnelSocket } = require('./proxyEngine');

/**
 * Starts a strictly loopback (127.0.0.1) HTTP-CONNECT/HTTP proxy bridge forwarding all
 * Chromium requests into an upstream SOCKS5 (with RFC 1929 auth) or SOCKS4a/HTTPS proxy.
 * Chromium/Playwright natively fails password-protected SOCKS5 proxies; this relay solves
 * that transparently per tab while keeping fail-closed behaviour intact.
 */
function startLocalProxyRelay({ proxy, creds = {} }) {
  return new Promise((resolve, reject) => {
    const activeSockets = new Set();

    const server = net.createServer((client) => {
      activeSockets.add(client);
      const cleanupClient = () => {
        activeSockets.delete(client);
        try { client.destroy(); } catch {}
      };
      client.on('error', cleanupClient);
      client.on('close', () => activeSockets.delete(client));

      let buf = Buffer.alloc(0);
      const onData = async (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const hdrEnd = buf.indexOf('\r\n\r\n');
        if (hdrEnd < 0) {
          if (buf.length > 32768) cleanupClient();
          return;
        }
        client.removeListener('data', onData);
        const headerRaw = buf.subarray(0, hdrEnd).toString('latin1');
        const extraBytes = buf.subarray(hdrEnd + 4);
        const lines = headerRaw.split('\r\n');
        const firstLine = lines[0] || '';
        const parts = firstLine.split(/\s+/);
        const method = (parts[0] || '').toUpperCase();
        const target = parts[1] || '';
        const httpVer = parts[2] || 'HTTP/1.1';

        try {
          if (method === 'CONNECT') {
            const colonIdx = target.lastIndexOf(':');
            const targetHost = colonIdx > 0 ? target.slice(0, colonIdx).replace(/^\[|\]$/g, '') : target;
            const targetPort = colonIdx > 0 ? Number(target.slice(colonIdx + 1)) || 443 : 443;
            if (!targetHost || !targetPort) {
              client.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
              return cleanupClient();
            }
            const upstream = await openTunnelSocket(proxy, targetHost, targetPort, creds, 15000);
            activeSockets.add(upstream);
            upstream.on('error', () => cleanupClient());
            upstream.on('close', () => {
              activeSockets.delete(upstream);
              cleanupClient();
            });
            client.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: local-bridge\r\n\r\n');
            if (extraBytes.length > 0) upstream.write(extraBytes);
            client.pipe(upstream);
            upstream.pipe(client);
            return;
          }

          // Plain HTTP request (e.g. GET http://example.com/path HTTP/1.1)
          const parsedUrl = new URL(target.startsWith('http://') || target.startsWith('https://') ? target : `http://${target}`);
          const targetHost = parsedUrl.hostname;
          const targetPort = Number(parsedUrl.port) || (parsedUrl.protocol === 'https:' ? 443 : 80);
          const pathWithQuery = `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`;
          const upProto = String((proxy && proxy.protocol) || 'HTTP').toUpperCase();

          if (upProto === 'HTTP' || upProto === 'HTTPS') {
            const upstream = await new Promise((resolveUp, rejectUp) => {
              const rawUp = net.createConnection({
                host: String(proxy.host || '').trim(),
                port: Number(proxy.port),
                autoSelectFamily: true,
                autoSelectFamilyAttemptTimeout: 300,
              });
              rawUp.setTimeout(15000, () => {
                try { rawUp.destroy(); } catch {}
                rejectUp(new Error('Upstream HTTP proxy connect timeout'));
              });
              rawUp.on('error', rejectUp);
              rawUp.once('connect', () => {
                if (upProto === 'HTTPS') {
                  const cleanHost = String(proxy.host || '').trim();
                  const opts = { socket: rawUp, rejectUnauthorized: false };
                  if (cleanHost && net.isIP(cleanHost) === 0) opts.servername = cleanHost;
                  const tUp = tls.connect(opts);
                  tUp.on('error', rejectUp);
                  tUp.once('secureConnect', () => {
                    tUp.setTimeout(0);
                    resolveUp(tUp);
                  });
                } else {
                  rawUp.setTimeout(0);
                  resolveUp(rawUp);
                }
              });
            });
            activeSockets.add(upstream);
            upstream.on('error', () => cleanupClient());
            upstream.on('close', () => {
              activeSockets.delete(upstream);
              cleanupClient();
            });
            const fullTargetUrl = target.includes('://') ? target : `http://${targetHost}:${targetPort}${pathWithQuery}`;
            const filteredHeaders = lines.slice(1).filter((l) => {
              const low = l.toLowerCase();
              return !low.startsWith('proxy-connection:') && !low.startsWith('proxy-authorization:');
            });
            const authHeader = (creds.username || creds.password)
              ? `\r\nProxy-Authorization: Basic ${Buffer.from(`${creds.username || ''}:${creds.password || ''}`).toString('base64')}`
              : '';
            const rewritten = `${method} ${fullTargetUrl} ${httpVer}${authHeader}\r\n${filteredHeaders.join('\r\n')}\r\n\r\n`;
            upstream.write(rewritten, 'latin1');
            if (extraBytes.length > 0) upstream.write(extraBytes);
            client.pipe(upstream);
            upstream.pipe(client);
            return;
          }

          const upstream = await openTunnelSocket(proxy, targetHost, targetPort, creds, 15000);
          activeSockets.add(upstream);
          upstream.on('error', () => cleanupClient());
          upstream.on('close', () => {
            activeSockets.delete(upstream);
            cleanupClient();
          });

          const filteredHeaders = lines.slice(1).filter((l) => {
            const low = l.toLowerCase();
            return !low.startsWith('proxy-connection:') && !low.startsWith('proxy-authorization:');
          });
          const rewritten = `${method} ${pathWithQuery} ${httpVer}\r\n${filteredHeaders.join('\r\n')}\r\n\r\n`;
          upstream.write(rewritten, 'latin1');
          if (extraBytes.length > 0) upstream.write(extraBytes);
          client.pipe(upstream);
          upstream.pipe(client);
        } catch (err) {
          try {
            client.write(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${err && err.message ? err.message : 'Upstream proxy tunnel failed'}`);
          } catch {}
          cleanupClient();
        }
      };
      client.on('data', onData);
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const port = addr && addr.port;
      resolve({
        port,
        serverUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((res) => {
          for (const s of Array.from(activeSockets)) {
            try { s.destroy(); } catch {}
          }
          activeSockets.clear();
          try {
            server.close(() => res());
          } catch {
            res();
          }
        }),
      });
    });
  });
}

module.exports = { startLocalProxyRelay };
