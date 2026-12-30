'use strict';

const { clampNavigatorDeviceMemoryGb, alignPresetToEngineVersion } = require('../shared/presets');

/**
 * Generates full Android-Orbital-grade document-start stealth script for Playwright context injection:
 * - WeakMap Function.prototype.toString [native code] masking
 * - Dynamic same-origin / about:blank iframe hook propagation
 * - Exact browser engine Chrome version alignment (UA + userAgentData + fullVersionList)
 * - Leak-Zero WebRTC RTCPeerConnection/SDP candidate rewrite (locks proxied tabs to verifiedExitIp only)
 * - DNS prefetch off meta guard + Clock/Timezone Intl consistency shim
 * - Navigator hardware/memory(1/2/4/8)/cores/touch + Desktop touch-surface suppression
 * - Viewport Deep Sync (screen, outer, DPR, visualViewport Proxy, screen.orientation, matchMedia pointer/hover)
 * - BatteryManager-prototyped Proxy (empty own keys) + NetworkInformation parity
 * - WebGL vendor/renderer/LOD bias/extension filter + WebGPU requestAdapter masking
 * - FontFaceSet & queryLocalFonts enumeration parity (no host font leakage on Mobile/macOS)
 * - Canvas pixel noise + ClientRects micro-jitter + Audio (getChannelData + copyFromChannel)
 * - Smart HTMLMediaElement.canPlayType split + SpeechSynthesis OS voices + MediaDevices ID hash rotation
 * - Contextual Entropy (monotonic performance.now jitter) & Strict Default Permissions Deny
 */
function computeTimezoneOffsetMinutesWest(tzId) {
  try {
    const now = new Date();
    const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzDate = new Date(now.toLocaleString('en-US', { timeZone: tzId }));
    return Math.round((utcDate.getTime() - tzDate.getTime()) / 60000);
  } catch {
    return 0;
  }
}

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
  const tzId = (region && region.timezone) || (isProxyMode ? 'America/New_York' : '');
  const tzOffsetMin = tzId ? computeTimezoneOffsetMinutesWest(tzId) : null;
  const orientationType = (isDesktop || Number(geometry.screenWidth) >= Number(geometry.screenHeight)) ? 'landscape-primary' : 'portrait-primary';
  const allowedFonts = isDesktop
    ? (isMac
      ? ['Arial', 'Helvetica', 'Helvetica Neue', 'Verdana', 'Georgia', 'Times New Roman', 'Courier New', 'Trebuchet MS', 'Roboto', 'Noto Sans', 'San Francisco', 'SF Pro Text']
      : ['Arial', 'Helvetica', 'Verdana', 'Georgia', 'Times New Roman', 'Courier New', 'Trebuchet MS', 'Tahoma', 'Segoe UI', 'Roboto', 'Noto Sans', 'Liberation Sans', 'DejaVu Sans'])
    : ['Roboto', 'Noto Sans', 'Droid Sans', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana'];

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
  var TZ_ID = ${JSON.stringify(tzId)};
  var TZ_OFFSET_MIN = ${JSON.stringify(tzOffsetMin)};
  var ORIENTATION_TYPE = ${JSON.stringify(orientationType)};
  var ALLOWED_FONTS = ${JSON.stringify(allowedFonts)};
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

  // WeakMap [native code] Function.prototype.toString mask
  var _maskedFns = typeof WeakMap === 'function' ? new WeakMap() : null;
  function maskFn(fn, nativeName) {
    if (typeof fn !== 'function' || !_maskedFns) return fn;
    try {
      var label = nativeName || fn.name || '';
      _maskedFns.set(fn, 'function ' + label + '() { [native code] }');
    } catch (e) {}
    return fn;
  }

  function applyRealmParity(win) {
    if (!win) return;
    var _symRealm = typeof Symbol === 'function' ? Symbol.for('_wkRealmApplied') : '_wkRealmApplied';
    if (win[_symRealm]) return;
    try { Object.defineProperty(win, _symRealm, { value: true, writable: false, enumerable: false, configurable: false }); } catch (e) { win[_symRealm] = true; }

    try {
      if (win.Function && win.Function.prototype && _maskedFns && !win.Function.prototype._wkToStrPatched) {
        var origToStr = win.Function.prototype.toString;
        var patchedToStr = function toString() {
          if (_maskedFns.has(this)) return _maskedFns.get(this);
          return origToStr.call(this);
        };
        _maskedFns.set(patchedToStr, 'function toString() { [native code] }');
        Object.defineProperty(win.Function.prototype, 'toString', { value: patchedToStr, writable: true, configurable: true });
        Object.defineProperty(win.Function.prototype, '_wkToStrPatched', { value: true, enumerable: false, configurable: false });
      }
    } catch (e) {}

    function defGetter(target, prop, fn) {
      try {
        var wrapped = maskFn(fn, 'get ' + prop);
        Object.defineProperty(target, prop, { get: wrapped, configurable: true });
      } catch (e) {}
    }

  // 0. DNS Prefetch Suppression on Proxied Tabs
  try {
    if (IS_PROXY_MODE && win.document && win.document.documentElement) {
      var m = win.document.createElement('meta');
      m.setAttribute('http-equiv', 'x-dns-prefetch-control');
      m.setAttribute('content', 'off');
      (win.document.head || win.document.documentElement).appendChild(m);
    }
  } catch (e) {}

  // 1. Leak-Zero WebRTC IP Guard when Proxied (rewrites host candidates & mDNS)
  try {
    if (IS_PROXY_MODE) {
      var rewriteCandidateIp = function(candStr) {
        if (!candStr || typeof candStr !== 'string') return candStr;
        if (!EXIT_IP) return '';
        var s = candStr;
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
        var NativeRtc = win[ctorName];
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
          pc.addEventListener = maskFn(function addEventListener(type, fn, opts) {
            if (type === 'icecandidate' && typeof fn === 'function') {
              return origAddEv(type, function(ev) {
                var wrapped = wrapIceEv(ev);
                if (!wrapped) return;
                return fn.call(this, wrapped);
              }, opts);
            }
            return origAddEv(type, fn, opts);
          }, 'addEventListener');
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
                  get: maskFn(function() {
                    var d = descProp.get.call(pc);
                    if (d && d.sdp) return { type: d.type, sdp: rewriteSdpText(d.sdp) };
                    return d;
                  }, 'get ' + prop)
                });
              }
            });
          } catch (e) {}
          return pc;
        }
        GuardedRtc.prototype = NativeRtc.prototype;
        try { Object.setPrototypeOf(GuardedRtc, NativeRtc); } catch (e) {}
        maskFn(GuardedRtc, ctorName);
        try { win[ctorName] = GuardedRtc; } catch (e) {}
      };
      patchRtc('RTCPeerConnection');
      patchRtc('webkitRTCPeerConnection');
    }
  } catch (e) {}

  // 2. Navigator hardware, synced UA/userAgentData & webdriver suppression
  if (typeof win.Navigator !== 'undefined' && win.Navigator.prototype) {
    defGetter(win.Navigator.prototype, 'webdriver', function() { return false; });
    defGetter(win.Navigator.prototype, 'userAgent', function() { return UA_STR; });
    defGetter(win.Navigator.prototype, 'platform', function() { return PLAT; });
    defGetter(win.Navigator.prototype, 'hardwareConcurrency', function() { return CORES; });
    defGetter(win.Navigator.prototype, 'deviceMemory', function() { return MEM_GB; });
    defGetter(win.Navigator.prototype, 'maxTouchPoints', function() { return MAX_TOUCH; });
    defGetter(win.Navigator.prototype, 'language', function() { return LANG; });
    defGetter(win.Navigator.prototype, 'languages', function() { return LANGS; });
    var uaDataObj = {
      brands: [
        { brand: 'Google Chrome', version: CH_MAJOR },
        { brand: 'Chromium', version: CH_MAJOR },
        { brand: 'Not_A Brand', version: '24' }
      ],
      mobile: !IS_DESKTOP,
      platform: ${JSON.stringify(platformClean)},
      getHighEntropyValues: maskFn(function getHighEntropyValues() {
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
      }, 'getHighEntropyValues'),
      toJSON: maskFn(function toJSON() { return { brands: uaDataObj.brands, mobile: !IS_DESKTOP, platform: ${JSON.stringify(platformClean)} }; }, 'toJSON')
    };
    defGetter(win.Navigator.prototype, 'userAgentData', function() { return uaDataObj; });
  }

  // 3. Viewport Deep Sync (Screen, DPR, visualViewport Proxy, screen.orientation, matchMedia & Desktop Touch Suppression)
  if (typeof win.Screen !== 'undefined' && win.Screen.prototype) {
    defGetter(win.Screen.prototype, 'width', function() { return SCREEN_W; });
    defGetter(win.Screen.prototype, 'height', function() { return SCREEN_H; });
    defGetter(win.Screen.prototype, 'availWidth', function() { return SCREEN_W; });
    defGetter(win.Screen.prototype, 'availHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });
    try {
      var orientProto = (win.screen && win.screen.orientation) ? Object.getPrototypeOf(win.screen.orientation) : Object.prototype;
      var orientObj = Object.create(orientProto);
      defGetter(orientObj, 'type', function() { return ORIENTATION_TYPE; });
      defGetter(orientObj, 'angle', function() { return 0; });
      orientObj.lock = maskFn(function lock() { return Promise.resolve(); }, 'lock');
      orientObj.unlock = maskFn(function unlock() {}, 'unlock');
      defGetter(win.Screen.prototype, 'orientation', function() { return orientObj; });
    } catch (e) {}
  }
  defGetter(win, 'devicePixelRatio', function() { return DPR; });
  defGetter(win, 'outerWidth', function() { return SCREEN_W; });
  defGetter(win, 'outerHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });
  try {
    if (win.visualViewport && typeof Proxy === 'function') {
      var nativeVv = win.visualViewport;
      var vvProxy = new Proxy(nativeVv, {
        get: function(t, k) {
          if (k === 'width') return VIEW_W;
          if (k === 'height') return VIEW_H;
          if (k === 'scale') return 1;
          if (k === 'offsetLeft' || k === 'offsetTop' || k === 'pageLeft' || k === 'pageTop') return 0;
          return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
        }
      });
      defGetter(win, 'visualViewport', function() { return vvProxy; });
    }
    if (typeof win.matchMedia === 'function') {
      var origMatchMedia = win.matchMedia.bind(win);
      win.matchMedia = maskFn(function matchMedia(query) {
        var res = origMatchMedia(query);
        var q = String(query || '').toLowerCase();
        var overrideMatches = null;
        if (q.indexOf('pointer: coarse') >= 0 || q.indexOf('any-pointer: coarse') >= 0) overrideMatches = !IS_DESKTOP;
        else if (q.indexOf('pointer: fine') >= 0 || q.indexOf('any-pointer: fine') >= 0) overrideMatches = IS_DESKTOP;
        else if (q.indexOf('hover: none') >= 0 || q.indexOf('any-hover: none') >= 0) overrideMatches = !IS_DESKTOP;
        else if (q.indexOf('hover: hover') >= 0 || q.indexOf('any-hover: hover') >= 0) overrideMatches = IS_DESKTOP;
        if (overrideMatches === null) return res;
        return new Proxy(res, {
          get: function(t, k) {
            if (k === 'matches') return overrideMatches;
            return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
          }
        });
      }, 'matchMedia');
    }
  } catch (e) {}
  if (IS_DESKTOP) {
    try {
      var tp = ['ontouchstart', 'ontouchmove', 'ontouchend', 'ontouchcancel'];
      var tgts = [win, win.document, win.HTMLElement && win.HTMLElement.prototype, win.Element && win.Element.prototype];
      for (var ti = 0; ti < tgts.length; ti++) {
        if (!tgts[ti]) continue;
        for (var pi2 = 0; pi2 < tp.length; pi2++) {
          if (tp[pi2] in tgts[ti]) { try { delete tgts[ti][tp[pi2]]; } catch (de) {} }
        }
      }
    } catch (e) {}
  }

  // 4. Network & BatteryManager-prototyped Proxy (empty own keys)
  if (win.navigator.connection) {
    var cp = Object.getPrototypeOf(win.navigator.connection) || win.navigator.connection;
    defGetter(cp, 'type', function() { return ${JSON.stringify(connType)}; });
    defGetter(cp, 'effectiveType', function() { return ${JSON.stringify(effType)}; });
    defGetter(cp, 'rtt', function() { return ${rtt}; });
    defGetter(cp, 'downlink', function() { return ${downlink}; });
  }
  if (win.Navigator && win.Navigator.prototype && typeof win.Navigator.prototype.getBattery === 'function') {
    var batState = {
      charging: IS_DESKTOP,
      chargingTime: IS_DESKTOP ? 0 : Infinity,
      dischargingTime: IS_DESKTOP ? Infinity : 18400,
      level: IS_DESKTOP ? 1.0 : Math.round((0.35 + (TAB_SEED % 45) * 0.01) * 100) / 100
    };
    var batProto = (typeof win.BatteryManager === 'function' && win.BatteryManager.prototype) ? win.BatteryManager.prototype : Object.prototype;
    var batBacking = Object.create(batProto);
    var batProxy = typeof Proxy === 'function' ? new Proxy(batBacking, {
      get: function(t, k) {
        if (k in batState) return batState[k];
        if (k === 'addEventListener' || k === 'removeEventListener') return maskFn(function(){}, String(k));
        if (k === 'dispatchEvent') return maskFn(function(){ return true; }, 'dispatchEvent');
        if (String(k).indexOf('on') === 0) return null;
        return t[k];
      },
      ownKeys: function() { return []; },
      getOwnPropertyDescriptor: function() { return undefined; }
    }) : Object.assign(batBacking, batState);
    try {
      Object.defineProperty(win.Navigator.prototype, 'getBattery', {
        value: maskFn(function getBattery() { return Promise.resolve(batProxy); }, 'getBattery'),
        writable: false, enumerable: false, configurable: false
      });
    } catch (e) {}
  }

  // 5. WebGL vendor/renderer/capability limits/extensions + WebGPU
  var DESK_EXTS = ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_compression_bptc', 'EXT_texture_compression_rgtc', 'EXT_texture_filter_anisotropic', 'WEBGL_debug_renderer_info'];
  var MOB_ONLY_EXTS = { WEBGL_compressed_texture_etc: true, WEBGL_compressed_texture_etc1: true, WEBGL_compressed_texture_astc: true, WEBGL_compressed_texture_pvrtc: true };
  var DESK_ONLY_EXTS = { WEBGL_compressed_texture_s3tc: true, EXT_texture_compression_bptc: true, EXT_texture_compression_rgtc: true };
  function patchWg(proto) {
    if (!proto || typeof proto.getParameter !== 'function') return;
    var orig = proto.getParameter;
    proto.getParameter = maskFn(function getParameter(p) {
      if (p === 37445) return WG_VENDOR;
      if (p === 37446) return WG_RENDERER;
      var v = orig.call(this, p);
      if (p === 3379) return IS_DESKTOP ? 16384 : 8192;
      if (p === 34045 && typeof v === 'number' && isFinite(v)) {
        return v + (((TAB_SEED & 0xFF) - 128) * 0.0009765625);
      }
      return v;
    }, 'getParameter');
    if (typeof proto.getSupportedExtensions === 'function') {
      var origExts = proto.getSupportedExtensions;
      proto.getSupportedExtensions = maskFn(function getSupportedExtensions() {
        var list = origExts.call(this) || [];
        var seen = Object.create(null);
        var filtered = [];
        for (var i = 0; i < list.length; i++) {
          var eName = list[i];
          if (IS_DESKTOP && MOB_ONLY_EXTS[eName]) continue;
          if (!IS_DESKTOP && DESK_ONLY_EXTS[eName]) continue;
          if (!seen[eName]) { seen[eName] = true; filtered.push(eName); }
        }
        if (IS_DESKTOP) {
          for (var j = 0; j < DESK_EXTS.length; j++) {
            if (!seen[DESK_EXTS[j]]) { seen[DESK_EXTS[j]] = true; filtered.push(DESK_EXTS[j]); }
          }
        }
        return filtered;
      }, 'getSupportedExtensions');
    }
  }
  if (typeof win.WebGLRenderingContext !== 'undefined') patchWg(win.WebGLRenderingContext.prototype);
  if (typeof win.WebGL2RenderingContext !== 'undefined') patchWg(win.WebGL2RenderingContext.prototype);
  if (win.navigator.gpu && typeof win.navigator.gpu.requestAdapter === 'function') {
    var origReq = win.navigator.gpu.requestAdapter.bind(win.navigator.gpu);
    var gpuInfo = Object.freeze({ vendor: GPU_ID, architecture: IS_DESKTOP ? 'desktop' : 'mobile', device: WG_RENDERER, description: WG_RENDERER });
    win.navigator.gpu.requestAdapter = maskFn(function requestAdapter(opts) {
      return origReq(opts).then(function(adapter) {
        if (!adapter) return adapter;
        return new Proxy(adapter, { get: function(t, k) { return k === 'info' ? gpuInfo : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]); } });
      });
    }, 'requestAdapter');
  }

  // 5b. Font Enumeration Parity (FontFaceSet.check & queryLocalFonts)
  try {
    var allowedFontSet = Object.create(null);
    for (var fi = 0; fi < ALLOWED_FONTS.length; fi++) allowedFontSet[ALLOWED_FONTS[fi].toLowerCase()] = ALLOWED_FONTS[fi];
    if (win.FontFaceSet && win.FontFaceSet.prototype && typeof win.FontFaceSet.prototype.check === 'function') {
      var origFontCheck = win.FontFaceSet.prototype.check;
      win.FontFaceSet.prototype.check = maskFn(function check(fontSpec, text) {
        var m = String(fontSpec || '').match(/["']([^"']+)["']\\s*$/);
        var fam = (m ? m[1] : String(fontSpec || '').split(',').pop() || '').trim().replace(/['"]/g, '').toLowerCase();
        if (fam && !allowedFontSet[fam] && !IS_DESKTOP) return false;
        if (fam && allowedFontSet[fam]) return true;
        return origFontCheck.call(this, fontSpec, text);
      }, 'check');
    }
    if (typeof win.queryLocalFonts === 'function') {
      win.queryLocalFonts = maskFn(function queryLocalFonts() {
        return Promise.resolve(ALLOWED_FONTS.map(function(fam) {
          return Object.freeze({ family: fam, fullName: fam, postscriptName: fam.replace(/\\s+/g, ''), style: 'Regular', blob: function() { return Promise.resolve(new Blob([])); } });
        }));
      }, 'queryLocalFonts');
    }
  } catch (e) {}

  // 6. Canvas & ClientRects sub-pixel jitter & Audio noise
  if (typeof win.CanvasRenderingContext2D !== 'undefined' && win.CanvasRenderingContext2D.prototype.getImageData) {
    var origGi = win.CanvasRenderingContext2D.prototype.getImageData;
    win.CanvasRenderingContext2D.prototype.getImageData = maskFn(function getImageData(sx, sy, sw, sh) {
      var img = origGi.call(this, sx, sy, sw, sh);
      var d = img && img.data;
      if (d && d.length) {
        for (var i = 0, idx = 0; i < d.length; i += 64, idx++) {
          d[i] = Math.max(0, Math.min(255, d[i] + PIXEL_TABLE[idx & 255]));
        }
      }
      return img;
    }, 'getImageData');
  }
  try {
    var rectEps = (((TAB_SEED & 31) - 15) * 0.00031);
    if (typeof win.Element !== 'undefined' && win.Element.prototype && typeof win.Element.prototype.getClientRects === 'function') {
      var origCr = win.Element.prototype.getClientRects;
      win.Element.prototype.getClientRects = maskFn(function getClientRects() {
        var list = origCr.call(this);
        if (!list || !list.length) return list;
        return Array.from(list).map(function(r) {
          return { left: r.left + rectEps, top: r.top, right: r.right + rectEps, bottom: r.bottom, width: r.width, height: r.height, x: r.x + rectEps, y: r.y, toJSON: function() { return this; } };
        });
      }, 'getClientRects');
    }
  } catch (e) {}
  if (typeof win.AudioBuffer !== 'undefined' && win.AudioBuffer.prototype) {
    if (win.AudioBuffer.prototype.getChannelData) {
      var origGcd = win.AudioBuffer.prototype.getChannelData;
      win.AudioBuffer.prototype.getChannelData = maskFn(function getChannelData(ch) {
        var b = origGcd.call(this, ch);
        if (b && b.length) {
          for (var i = 0, idx = 0; i < b.length; i += 96, idx++) b[i] += AUDIO_TABLE[idx & 127];
        }
        return b;
      }, 'getChannelData');
    }
    if (win.AudioBuffer.prototype.copyFromChannel) {
      var origCfc = win.AudioBuffer.prototype.copyFromChannel;
      win.AudioBuffer.prototype.copyFromChannel = maskFn(function copyFromChannel(dst, ch, off) {
        origCfc.apply(this, arguments);
        if (dst && dst.length) {
          for (var i = 0, idx = 0; i < dst.length; i += 96, idx++) dst[i] += AUDIO_TABLE[idx & 127];
        }
      }, 'copyFromChannel');
    }
  }

  // 7. MediaDevices ID hash rotation
  try {
    if (win.navigator.mediaDevices && typeof win.navigator.mediaDevices.enumerateDevices === 'function') {
      var origEnum = win.navigator.mediaDevices.enumerateDevices.bind(win.navigator.mediaDevices);
      var hashId = function(raw, idx) {
        var h = TAB_SEED ^ (idx * 2654435761);
        for (var c = 0; c < raw.length; c++) h = Math.imul(h ^ raw.charCodeAt(c), 16777619);
        return ((h >>> 0).toString(16).padStart(8, '0') + ((h ^ 0xA5A55A5A) >>> 0).toString(16).padStart(8, '0'));
      };
      win.navigator.mediaDevices.enumerateDevices = maskFn(function enumerateDevices() {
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
      }, 'enumerateDevices');
    }
  } catch (e) {}

  // 8. Smart codec variation + SpeechSynthesis voices + Desktop sensor block
  if (typeof win.HTMLMediaElement !== 'undefined' && win.HTMLMediaElement.prototype.canPlayType) {
    var origCpt = win.HTMLMediaElement.prototype.canPlayType;
    win.HTMLMediaElement.prototype.canPlayType = maskFn(function canPlayType(type) {
      var t = String(type || '').toLowerCase().trim();
      var opt = (t.indexOf('av01') >= 0 || t.indexOf('hev1') >= 0 || t.indexOf('hvc1') >= 0 ||
        t.indexOf('ac-3') >= 0 || t.indexOf('ec-3') >= 0 || t.indexOf('flac') >= 0);
      if (opt) {
        var h = 0;
        for (var i = 0; i < t.length; i++) h = ((h << 5) - h + t.charCodeAt(i)) | 0;
        if ((((TAB_SEED ^ h) >>> 0) & 1) === 1) return '';
      }
      return origCpt.call(this, type);
    }, 'canPlayType');
  }
  if (win.speechSynthesis && typeof win.speechSynthesis.getVoices === 'function') {
    win.speechSynthesis.getVoices = maskFn(function getVoices() {
      return VOICES.map(function(v, idx) {
        return Object.freeze({ name: v.name, lang: v.lang, voiceURI: v.name, localService: !!v.localService, default: idx === 0 });
      });
    }, 'getVoices');
  }
  if (IS_DESKTOP) {
    ['Accelerometer', 'Gyroscope', 'LinearAccelerationSensor', 'AbsoluteOrientationSensor', 'RelativeOrientationSensor'].forEach(function(sn) {
      if (typeof win[sn] === 'function') {
        try { win[sn] = function() { throw new win.DOMException('Sensor not available', 'NotReadableError'); }; } catch (e) {}
      }
    });
  }

  // 9. Contextual Entropy (monotonic performance.now jitter) + Clock/Timezone Guard + Strict Permissions Deny
  try {
    if (win.performance && typeof win.performance.now === 'function') {
      var origPerfNow = win.performance.now.bind(win.performance);
      var lastPerf = 0;
      var perfSeed = (TAB_SEED & 255) * 0.00025;
      win.performance.now = maskFn(function now() {
        var raw = origPerfNow() + perfSeed + ((prng() - 0.5) * 0.04);
        if (raw <= lastPerf) raw = lastPerf + 0.001;
        lastPerf = raw;
        return raw;
      }, 'now');
    }
    if (TZ_OFFSET_MIN !== null && win.Date && win.Date.prototype && typeof win.Date.prototype.getTimezoneOffset === 'function') {
      win.Date.prototype.getTimezoneOffset = maskFn(function getTimezoneOffset() { return TZ_OFFSET_MIN; }, 'getTimezoneOffset');
    }
    if (TZ_ID && win.Intl && win.Intl.DateTimeFormat && typeof win.Intl.DateTimeFormat.prototype.resolvedOptions === 'function') {
      var origResolvedOpts = win.Intl.DateTimeFormat.prototype.resolvedOptions;
      win.Intl.DateTimeFormat.prototype.resolvedOptions = maskFn(function resolvedOptions() {
        var opts = origResolvedOpts.call(this);
        if (opts && !opts.timeZone) opts.timeZone = TZ_ID;
        return opts;
      }, 'resolvedOptions');
    }
    if (win.navigator.permissions && typeof win.navigator.permissions.query === 'function') {
      var origPermQuery = win.navigator.permissions.query.bind(win.navigator.permissions);
      var blockedPerms = { camera: true, microphone: true, notifications: true, midi: true, 'clipboard-read': true };
      win.navigator.permissions.query = maskFn(function query(desc) {
        var pname = desc && desc.name ? String(desc.name).toLowerCase() : '';
        if (blockedPerms[pname]) {
          return Promise.resolve({ state: 'denied', name: pname, onchange: null, addEventListener: function(){}, removeEventListener: function(){}, dispatchEvent: function(){ return true; } });
        }
        return origPermQuery(desc);
      }, 'query');
    }
  } catch (e) {}

  // 10. Dynamic Same-Origin / about:blank Iframe Hook Propagation
  try {
    if (win.HTMLIFrameElement && win.HTMLIFrameElement.prototype) {
      var cwDesc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'contentWindow');
      if (cwDesc && typeof cwDesc.get === 'function') {
        Object.defineProperty(win.HTMLIFrameElement.prototype, 'contentWindow', {
          configurable: true,
          get: maskFn(function() {
            var childWin = cwDesc.get.call(this);
            try { if (childWin && childWin.document) applyRealmParity(childWin); } catch (e) {}
            return childWin;
          }, 'get contentWindow')
        });
      }
      var cdDesc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'contentDocument');
      if (cdDesc && typeof cdDesc.get === 'function') {
        Object.defineProperty(win.HTMLIFrameElement.prototype, 'contentDocument', {
          configurable: true,
          get: maskFn(function() {
            var childDoc = cdDesc.get.call(this);
            try {
              var cw = childDoc && childDoc.defaultView;
              if (cw) applyRealmParity(cw);
            } catch (e) {}
            return childDoc;
          }, 'get contentDocument')
        });
      }
    }
  } catch (e) {}
  }

  applyRealmParity(window);
})();
`;
}

module.exports = { buildContextStealthScript };
