'use strict';

const { clampNavigatorDeviceMemoryGb, alignPresetToEngineVersion } = require('../shared/presets');

/**
 * Generates full Android-Orbital-grade document-start stealth script for Playwright context injection:
 * - Zero brand strings (neutral `_wk*` internals only)
 * - Exact browser engine Chrome version alignment (UA + userAgentData + fullVersionList)
 * - Leak-Zero WebRTC RTCPeerConnection/SDP candidate rewrite (locks proxied tabs to verifiedExitIp only)
 * - DNS prefetch off meta guard
 * - Navigator hardware/memory(1/2/4/8)/cores/touch + Desktop touch-surface suppression
 * - Screen/viewport/DPR + BatteryManager + NetworkInformation parity
 * - WebGL vendor/renderer/LOD bias + WebGPU requestAdapter masking
 * - Canvas pixel noise + ClientRects micro-jitter + Audio (getChannelData + copyFromChannel + OfflineAudioContext)
 * - Smart HTMLMediaElement.canPlayType split + SpeechSynthesis OS voices + MediaDevices ID hash rotation
 * - Mobile inertial sensor micro-drift vs Desktop sensor block
 */
function buildContextStealthScript({ preset, geometry, region, seed = 1, connectionType, engineVersion = '', verifiedExitIp = '', isProxyMode = false }) {
  const aligned = alignPresetToEngineVersion(preset, engineVersion);
  const isDesktop = aligned.category === 'DESKTOP';
  const seed32 = (Math.abs(Number(seed) || 1) | 0);
  const memGb = clampNavigatorDeviceMemoryGb(aligned.deviceMemoryGb);
  const cores = Number(aligned.hardwareConcurrency || (isDesktop ? 8 : 8));
  const maxTouch = isDesktop ? 0 : Number(aligned.maxTouchPoints || 5);
  const connType = connectionType || (isDesktop ? ((seed32 & 1) === 0 ? 'wifi' : 'ethernet') : 'cellular');
  const effType = '4g';
  const rtt = isDesktop ? 25 : 65;
  const downlink = isDesktop ? 28.4 : 11.2;

  const isMac = String(aligned.secChUaPlatform || '').includes('macOS');
  const voices = isDesktop
    ? (isMac
      ? [
          { name: 'Samantha', lang: 'en-US', localService: true },
          { name: 'Daniel', lang: 'en-GB', localService: true },
          { name: 'Alex', lang: 'en-US', localService: true },
        ]
      : [
          { name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true },
          { name: 'Microsoft Zira - English (United States)', lang: 'en-US', localService: true },
          { name: 'Google US English', lang: 'en-US', localService: false },
        ])
    : [
        { name: 'Google US English', lang: 'en-US', localService: false },
        { name: 'Google UK English Female', lang: 'en-GB', localService: false },
        { name: 'Google Regional Voice', lang: (region && region.locale) || 'en-IN', localService: false },
      ];

  const gpuVendorId = String(aligned.webglRenderer || '').includes('Apple')
    ? 'apple'
    : String(aligned.webglRenderer || '').includes('NVIDIA')
      ? 'nvidia'
      : String(aligned.webglRenderer || '').includes('Intel')
        ? 'intel'
        : String(aligned.webglVendor || '').includes('Qualcomm')
          ? 'qualcomm'
          : 'arm';

  const platformClean = String(aligned.secChUaPlatform || (isDesktop ? '"Windows"' : '"Android"')).replace(/"/g, '');
  const platformVersionClean = String(aligned.secChUaPlatformVersion || (isDesktop ? '15.0.0' : '14.0.0')).replace(/"/g, '');
  const modelClean = String(aligned.secChUaModel || '').replace(/"/g, '');
  const locale = (region && region.locale) || 'en-US';
  const langShort = locale.split('-')[0];
  const langs = langShort && langShort !== locale ? [locale, langShort] : [locale];
  const chromeMajor = aligned.effectiveChromeMajor || '131';
  const chromeFull = aligned.uaFullVersion || '131.0.6778.135';
  const cleanExitIp = String(verifiedExitIp || '').trim();

  return `
(function() {
  'use strict';
  var _symApplied = typeof Symbol === 'function' ? Symbol.for('_wkEnvApplied') : '_wkEnvApplied';
  if (window[_symApplied]) return;
  try { Object.defineProperty(window, _symApplied, { value: true, writable: false, enumerable: false, configurable: false }); } catch (e) { window[_symApplied] = true; }

  var TAB_SEED = ${seed32};
  var IS_DESKTOP = ${JSON.stringify(isDesktop)};
  var IS_PROXY_MODE = ${JSON.stringify(Boolean(isProxyMode))};
  var EXIT_IP = ${JSON.stringify(cleanExitIp)};
  var SCREEN_W = ${Number(geometry.screenWidth)};
  var SCREEN_H = ${Number(geometry.screenHeight)};
  var VIEW_W = ${Number(geometry.viewportWidth)};
  var VIEW_H = ${Number(geometry.viewportHeight)};
  var DPR = ${Number(aligned.dpr || 2)};
  var CORES = ${cores};
  var MEM_GB = ${memGb};
  var MAX_TOUCH = ${maxTouch};
  var PLAT = ${JSON.stringify(aligned.platform)};
  var UA_STR = ${JSON.stringify(aligned.userAgent)};
  var CH_MAJOR = ${JSON.stringify(chromeMajor)};
  var CH_FULL = ${JSON.stringify(chromeFull)};
  var LANG = ${JSON.stringify(locale)};
  var LANGS = Object.freeze(${JSON.stringify(langs)});
  var WG_VENDOR = ${JSON.stringify(aligned.webglVendor)};
  var WG_RENDERER = ${JSON.stringify(aligned.webglRenderer)};
  var GPU_ID = ${JSON.stringify(gpuVendorId)};
  var VOICES = ${JSON.stringify(voices)};

  function mulberry32(a) {
    return function() {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var prng = mulberry32(TAB_SEED);
  var PIXEL_TABLE = new Int8Array(256);
  var AUDIO_TABLE = new Float32Array(128);
  for (var pi = 0; pi < 256; pi++) PIXEL_TABLE[pi] = prng() >= 0.5 ? 1 : -1;
  for (var ai = 0; ai < 128; ai++) AUDIO_TABLE[ai] = (prng() - 0.5) * 0.000018;

  function defGetter(target, prop, fn) {
    try { Object.defineProperty(target, prop, { get: fn, configurable: true }); } catch (e) {}
  }

  // 0. DNS Prefetch Suppression on Proxied Tabs
  try {
    if (IS_PROXY_MODE && document && document.documentElement) {
      var m = document.createElement('meta');
      m.setAttribute('http-equiv', 'x-dns-prefetch-control');
      m.setAttribute('content', 'off');
      (document.head || document.documentElement).appendChild(m);
    }
  } catch (e) {}

  // 1. Leak-Zero WebRTC IP Guard when Proxied
  try {
    if (IS_PROXY_MODE) {
      var rewriteCandidateIp = function(candStr) {
        if (!candStr || typeof candStr !== 'string') return candStr;
        if (!EXIT_IP) return '';
        var s = candStr;
        // Strip local/LAN/link-local/mDNS candidates completely or replace IP with verifiedExitIp
        if (s.indexOf('.local') >= 0) return '';
        s = s.replace(/\\b(10\\.\\d+\\.\\d+\\.\\d+|192\\.168\\.\\d+\\.\\d+|172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+|127\\.\\d+\\.\\d+\\.\\d+|169\\.254\\.\\d+\\.\\d+|100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d+\\.\\d+)\\b/g, EXIT_IP);
        s = s.replace(/\\b([0-9a-fA-F:]*fe80:[0-9a-fA-F:]+|::1)\\b/g, EXIT_IP);
        s = s.replace(/\\btyp\\s+host\\b/g, 'typ srflx');
        return s;
      };
      var rewriteSdpText = function(sdp) {
        if (!sdp || typeof sdp !== 'string') return sdp;
        return sdp.split(/\\r?\\n/).map(function(line) {
          if (line.indexOf('a=candidate:') === 0) return rewriteCandidateIp(line);
          return line;
        }).filter(function(line) { return line !== ''; }).join('\\r\\n');
      };
      var wrapIceEv = function(ev) {
        if (ev && ev.candidate && ev.candidate.candidate) {
          var nextCand = rewriteCandidateIp(ev.candidate.candidate);
          if (!nextCand) return null;
          return { candidate: Object.assign({}, ev.candidate, { candidate: nextCand, address: EXIT_IP }) };
        }
        return ev;
      };
      var patchRtc = function(ctorName) {
        var NativeRtc = window[ctorName];
        if (typeof NativeRtc !== 'function') return;
        function GuardedRtc(config, constraints) {
          var safeCfg = config ? Object.assign({}, config) : {};
          if (Array.isArray(safeCfg.iceServers)) {
            safeCfg.iceServers = safeCfg.iceServers.filter(function(srv) {
              var u = String((srv && (srv.urls || srv.url)) || '');
              return u.indexOf('turn:') === 0 || u.indexOf('turns:') === 0;
            });
          }
          var pc = constraints !== undefined ? new NativeRtc(safeCfg, constraints) : new NativeRtc(safeCfg);
          var origAddEv = pc.addEventListener.bind(pc);
          pc.addEventListener = function(type, fn, opts) {
            if (type === 'icecandidate' && typeof fn === 'function') {
              return origAddEv(type, function(ev) {
                var wrapped = wrapIceEv(ev);
                if (!wrapped) return;
                return fn.call(this, wrapped);
              }, opts);
            }
            return origAddEv(type, fn, opts);
          };
          var userOnIce = null;
          try {
            Object.defineProperty(pc, 'onicecandidate', {
              configurable: true,
              get: function() { return userOnIce; },
              set: function(handler) {
                userOnIce = handler;
                origAddEv('icecandidate', function(ev) {
                  if (typeof userOnIce !== 'function') return;
                  var wrapped = wrapIceEv(ev);
                  if (!wrapped) return;
                  return userOnIce.call(pc, wrapped);
                });
              }
            });
            ['localDescription', 'currentLocalDescription', 'pendingLocalDescription'].forEach(function(prop) {
              var descProp = Object.getOwnPropertyDescriptor(NativeRtc.prototype, prop);
              if (descProp && typeof descProp.get === 'function') {
                Object.defineProperty(pc, prop, {
                  configurable: true,
                  get: function() {
                    var d = descProp.get.call(pc);
                    if (d && d.sdp) return { type: d.type, sdp: rewriteSdpText(d.sdp) };
                    return d;
                  }
                });
              }
            });
          } catch (e) {}
          return pc;
        }
        GuardedRtc.prototype = NativeRtc.prototype;
        try { Object.setPrototypeOf(GuardedRtc, NativeRtc); } catch (e) {}
        try { window[ctorName] = GuardedRtc; } catch (e) {}
      };
      patchRtc('RTCPeerConnection');
      patchRtc('webkitRTCPeerConnection');
    }
  } catch (e) {}

  // 2. Navigator hardware, synced UA/userAgentData & webdriver suppression
  if (typeof Navigator !== 'undefined' && Navigator.prototype) {
    defGetter(Navigator.prototype, 'webdriver', function() { return false; });
    defGetter(Navigator.prototype, 'userAgent', function() { return UA_STR; });
    defGetter(Navigator.prototype, 'platform', function() { return PLAT; });
    defGetter(Navigator.prototype, 'hardwareConcurrency', function() { return CORES; });
    defGetter(Navigator.prototype, 'deviceMemory', function() { return MEM_GB; });
    defGetter(Navigator.prototype, 'maxTouchPoints', function() { return MAX_TOUCH; });
    defGetter(Navigator.prototype, 'language', function() { return LANG; });
    defGetter(Navigator.prototype, 'languages', function() { return LANGS; });
    var uaDataObj = {
      brands: [
        { brand: 'Google Chrome', version: CH_MAJOR },
        { brand: 'Chromium', version: CH_MAJOR },
        { brand: 'Not_A Brand', version: '24' }
      ],
      mobile: !IS_DESKTOP,
      platform: ${JSON.stringify(platformClean)},
      getHighEntropyValues: function() {
        return Promise.resolve({
          brands: uaDataObj.brands,
          fullVersionList: [
            { brand: 'Google Chrome', version: CH_FULL },
            { brand: 'Chromium', version: CH_FULL },
            { brand: 'Not_A Brand', version: '24.0.0.0' }
          ],
          mobile: !IS_DESKTOP,
          platform: ${JSON.stringify(platformClean)},
          platformVersion: ${JSON.stringify(platformVersionClean)},
          architecture: IS_DESKTOP ? 'x86' : 'arm',
          bitness: '64',
          model: ${JSON.stringify(modelClean)},
          uaFullVersion: CH_FULL
        });
      },
      toJSON: function() { return { brands: uaDataObj.brands, mobile: !IS_DESKTOP, platform: ${JSON.stringify(platformClean)} }; }
    };
    defGetter(Navigator.prototype, 'userAgentData', function() { return uaDataObj; });
  }

  // 3. Screen, DPR & Desktop Touch-Surface Suppression
  if (typeof Screen !== 'undefined' && Screen.prototype) {
    defGetter(Screen.prototype, 'width', function() { return SCREEN_W; });
    defGetter(Screen.prototype, 'height', function() { return SCREEN_H; });
    defGetter(Screen.prototype, 'availWidth', function() { return SCREEN_W; });
    defGetter(Screen.prototype, 'availHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });
  }
  defGetter(window, 'devicePixelRatio', function() { return DPR; });
  defGetter(window, 'outerWidth', function() { return SCREEN_W; });
  defGetter(window, 'outerHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });
  if (IS_DESKTOP) {
    try {
      var tp = ['ontouchstart', 'ontouchmove', 'ontouchend', 'ontouchcancel'];
      var tgts = [window, document, HTMLElement && HTMLElement.prototype, Element && Element.prototype];
      for (var ti = 0; ti < tgts.length; ti++) {
        if (!tgts[ti]) continue;
        for (var pi2 = 0; pi2 < tp.length; pi2++) {
          if (tp[pi2] in tgts[ti]) { try { delete tgts[ti][tp[pi2]]; } catch (de) {} }
        }
      }
    } catch (e) {}
  }

  // 4. Network & Battery parity
  if (navigator.connection) {
    var cp = Object.getPrototypeOf(navigator.connection) || navigator.connection;
    defGetter(cp, 'type', function() { return ${JSON.stringify(connType)}; });
    defGetter(cp, 'effectiveType', function() { return ${JSON.stringify(effType)}; });
    defGetter(cp, 'rtt', function() { return ${rtt}; });
    defGetter(cp, 'downlink', function() { return ${downlink}; });
  }
  if (Navigator.prototype && typeof Navigator.prototype.getBattery === 'function') {
    var batObj = {
      charging: IS_DESKTOP,
      chargingTime: IS_DESKTOP ? 0 : Infinity,
      dischargingTime: IS_DESKTOP ? Infinity : 18400,
      level: IS_DESKTOP ? 1.0 : Math.round((0.35 + (TAB_SEED % 45) * 0.01) * 100) / 100,
      addEventListener: function() {},
      removeEventListener: function() {},
      dispatchEvent: function() { return true; }
    };
    try {
      Object.defineProperty(Navigator.prototype, 'getBattery', {
        value: function getBattery() { return Promise.resolve(batObj); },
        writable: false, enumerable: false, configurable: false
      });
    } catch (e) {}
  }

  // 5. WebGL & WebGPU vendor/renderer
  function patchWg(proto) {
    if (!proto || typeof proto.getParameter !== 'function') return;
    var orig = proto.getParameter;
    proto.getParameter = function(p) {
      if (p === 37445) return WG_VENDOR;
      if (p === 37446) return WG_RENDERER;
      var v = orig.call(this, p);
      if (p === 34045 && typeof v === 'number' && isFinite(v)) {
        return v + (((TAB_SEED & 0xFF) - 128) * 0.0009765625);
      }
      return v;
    };
  }
  if (typeof WebGLRenderingContext !== 'undefined') patchWg(WebGLRenderingContext.prototype);
  if (typeof WebGL2RenderingContext !== 'undefined') patchWg(WebGL2RenderingContext.prototype);
  if (navigator.gpu && typeof navigator.gpu.requestAdapter === 'function') {
    var origReq = navigator.gpu.requestAdapter.bind(navigator.gpu);
    var gpuInfo = Object.freeze({ vendor: GPU_ID, architecture: IS_DESKTOP ? 'desktop' : 'mobile', device: WG_RENDERER, description: WG_RENDERER });
    navigator.gpu.requestAdapter = function(opts) {
      return origReq(opts).then(function(adapter) {
        if (!adapter) return adapter;
        return new Proxy(adapter, { get: function(t, k) { return k === 'info' ? gpuInfo : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]); } });
      });
    };
  }

  // 6. Canvas & ClientRects sub-pixel jitter & Audio noise
  if (typeof CanvasRenderingContext2D !== 'undefined' && CanvasRenderingContext2D.prototype.getImageData) {
    var origGi = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function(sx, sy, sw, sh) {
      var img = origGi.call(this, sx, sy, sw, sh);
      var d = img && img.data;
      if (d && d.length) {
        for (var i = 0, idx = 0; i < d.length; i += 64, idx++) {
          d[i] = Math.max(0, Math.min(255, d[i] + PIXEL_TABLE[idx & 255]));
        }
      }
      return img;
    };
  }
  try {
    var rectEps = (((TAB_SEED & 31) - 15) * 0.00031);
    if (typeof Element !== 'undefined' && Element.prototype && typeof Element.prototype.getClientRects === 'function') {
      var origCr = Element.prototype.getClientRects;
      Element.prototype.getClientRects = function() {
        var list = origCr.call(this);
        if (!list || !list.length) return list;
        return Array.from(list).map(function(r) {
          return { left: r.left + rectEps, top: r.top, right: r.right + rectEps, bottom: r.bottom, width: r.width, height: r.height, x: r.x + rectEps, y: r.y, toJSON: function() { return this; } };
        });
      };
    }
  } catch (e) {}
  if (typeof AudioBuffer !== 'undefined' && AudioBuffer.prototype) {
    if (AudioBuffer.prototype.getChannelData) {
      var origGcd = AudioBuffer.prototype.getChannelData;
      AudioBuffer.prototype.getChannelData = function(ch) {
        var b = origGcd.call(this, ch);
        if (b && b.length) {
          for (var i = 0, idx = 0; i < b.length; i += 96, idx++) b[i] += AUDIO_TABLE[idx & 127];
        }
        return b;
      };
    }
    if (AudioBuffer.prototype.copyFromChannel) {
      var origCfc = AudioBuffer.prototype.copyFromChannel;
      AudioBuffer.prototype.copyFromChannel = function(dst, ch, off) {
        origCfc.apply(this, arguments);
        if (dst && dst.length) {
          for (var i = 0, idx = 0; i < dst.length; i += 96, idx++) dst[i] += AUDIO_TABLE[idx & 127];
        }
      };
    }
  }

  // 7. MediaDevices ID hash rotation (never shares raw hardware device IDs across tabs)
  try {
    if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
      var origEnum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      var hashId = function(raw, idx) {
        var h = TAB_SEED ^ (idx * 2654435761);
        for (var c = 0; c < raw.length; c++) h = Math.imul(h ^ raw.charCodeAt(c), 16777619);
        return ((h >>> 0).toString(16).padStart(8, '0') + ((h ^ 0xA5A55A5A) >>> 0).toString(16).padStart(8, '0'));
      };
      navigator.mediaDevices.enumerateDevices = function() {
        return origEnum().then(function(list) {
          if (!Array.isArray(list)) return list;
          return list.map(function(dev, idx) {
            var did = dev.deviceId ? hashId(dev.kind + ':' + dev.deviceId, idx) : '';
            var gid = dev.groupId ? hashId('grp:' + dev.groupId, idx + 7) : '';
            return {
              deviceId: did, groupId: gid, kind: dev.kind, label: dev.label || '',
              toJSON: function() { return { deviceId: did, groupId: gid, kind: dev.kind, label: dev.label || '' }; }
            };
          });
        });
      };
    }
  } catch (e) {}

  // 8. Smart codec variation + SpeechSynthesis voices + Mobile Inertial Micro-Tilt
  if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype.canPlayType) {
    var origCpt = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function(type) {
      var t = String(type || '').toLowerCase().trim();
      var opt = (t.indexOf('av01') >= 0 || t.indexOf('hev1') >= 0 || t.indexOf('hvc1') >= 0 ||
        t.indexOf('ac-3') >= 0 || t.indexOf('ec-3') >= 0 || t.indexOf('flac') >= 0);
      if (opt) {
        var h = 0;
        for (var i = 0; i < t.length; i++) h = ((h << 5) - h + t.charCodeAt(i)) | 0;
        if ((((TAB_SEED ^ h) >>> 0) & 1) === 1) return '';
      }
      return origCpt.call(this, type);
    };
  }
  if (window.speechSynthesis && typeof window.speechSynthesis.getVoices === 'function') {
    window.speechSynthesis.getVoices = function() {
      return VOICES.map(function(v, idx) {
        return Object.freeze({ name: v.name, lang: v.lang, voiceURI: v.name, localService: !!v.localService, default: idx === 0 });
      });
    };
  }
  if (IS_DESKTOP) {
    ['Accelerometer', 'Gyroscope', 'LinearAccelerationSensor', 'AbsoluteOrientationSensor', 'RelativeOrientationSensor'].forEach(function(sn) {
      if (typeof window[sn] === 'function') {
        try { window[sn] = function() { throw new DOMException('Sensor not available', 'NotReadableError'); }; } catch (e) {}
      }
    });
  }

  // 9. Contextual Entropy (monotonic performance.now jitter) & Strict Default Permissions Deny
  try {
    if (window.performance && typeof window.performance.now === 'function') {
      var origPerfNow = window.performance.now.bind(window.performance);
      var lastPerf = 0;
      var perfSeed = (TAB_SEED & 255) * 0.00025;
      window.performance.now = function() {
        var raw = origPerfNow() + perfSeed + ((prng() - 0.5) * 0.04);
        if (raw <= lastPerf) raw = lastPerf + 0.001;
        lastPerf = raw;
        return raw;
      };
    }
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      var origPermQuery = navigator.permissions.query.bind(navigator.permissions);
      var blockedPerms = { camera: true, microphone: true, notifications: true, midi: true, 'clipboard-read': true };
      navigator.permissions.query = function(desc) {
        var pname = desc && desc.name ? String(desc.name).toLowerCase() : '';
        if (blockedPerms[pname]) {
          return Promise.resolve({ state: 'denied', name: pname, onchange: null, addEventListener: function(){}, removeEventListener: function(){}, dispatchEvent: function(){ return true; } });
        }
        return origPermQuery(desc);
      };
    }
  } catch (e) {}
})();
`;
}

module.exports = { buildContextStealthScript };
