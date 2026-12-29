'use strict';

const { clampNavigatorDeviceMemoryGb } = require('../shared/presets');

/**
 * Generates clean document-start stealth script for Playwright context injection.
 * Strictly zero brand/bridge leak strings (uses neutral `_wk*` internals only).
 */
function buildContextStealthScript({ preset, geometry, region, seed = 1, connectionType }) {
  const isDesktop = preset.category === 'DESKTOP';
  const seed32 = (Math.abs(Number(seed) || 1) | 0);
  const memGb = clampNavigatorDeviceMemoryGb(preset.deviceMemoryGb);
  const cores = Number(preset.hardwareConcurrency || (isDesktop ? 8 : 8));
  const maxTouch = isDesktop ? 0 : Number(preset.maxTouchPoints || 5);
  const connType = connectionType || (isDesktop ? ((seed32 & 1) === 0 ? 'wifi' : 'ethernet') : 'cellular');
  const effType = '4g';
  const rtt = isDesktop ? 25 : 65;
  const downlink = isDesktop ? 28.4 : 11.2;

  const isMac = String(preset.secChUaPlatform || '').includes('macOS');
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

  const gpuVendorId = String(preset.webglRenderer || '').includes('Apple')
    ? 'apple'
    : String(preset.webglRenderer || '').includes('NVIDIA')
      ? 'nvidia'
      : String(preset.webglRenderer || '').includes('Intel')
        ? 'intel'
        : String(preset.webglVendor || '').includes('Qualcomm')
          ? 'qualcomm'
          : 'arm';

  const platformClean = String(preset.secChUaPlatform || (isDesktop ? '"Windows"' : '"Android"')).replace(/"/g, '');
  const platformVersionClean = String(preset.secChUaPlatformVersion || (isDesktop ? '15.0.0' : '14.0.0')).replace(/"/g, '');
  const modelClean = String(preset.secChUaModel || '').replace(/"/g, '');
  const locale = (region && region.locale) || 'en-US';
  const langShort = locale.split('-')[0];
  const langs = langShort && langShort !== locale ? [locale, langShort] : [locale];

  return `
(function() {
  'use strict';
  var _symApplied = typeof Symbol === 'function' ? Symbol.for('_wkEnvApplied') : '_wkEnvApplied';
  if (window[_symApplied]) return;
  try { Object.defineProperty(window, _symApplied, { value: true, writable: false, enumerable: false, configurable: false }); } catch (e) { window[_symApplied] = true; }

  var TAB_SEED = ${seed32};
  var IS_DESKTOP = ${JSON.stringify(isDesktop)};
  var SCREEN_W = ${Number(geometry.screenWidth)};
  var SCREEN_H = ${Number(geometry.screenHeight)};
  var VIEW_W = ${Number(geometry.viewportWidth)};
  var VIEW_H = ${Number(geometry.viewportHeight)};
  var DPR = ${Number(preset.dpr || 2)};
  var CORES = ${cores};
  var MEM_GB = ${memGb};
  var MAX_TOUCH = ${maxTouch};
  var PLAT = ${JSON.stringify(preset.platform)};
  var LANG = ${JSON.stringify(locale)};
  var LANGS = Object.freeze(${JSON.stringify(langs)});
  var WG_VENDOR = ${JSON.stringify(preset.webglVendor)};
  var WG_RENDERER = ${JSON.stringify(preset.webglRenderer)};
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

  // 1. Navigator hardware & webdriver suppression
  if (typeof Navigator !== 'undefined' && Navigator.prototype) {
    defGetter(Navigator.prototype, 'webdriver', function() { return false; });
    defGetter(Navigator.prototype, 'platform', function() { return PLAT; });
    defGetter(Navigator.prototype, 'hardwareConcurrency', function() { return CORES; });
    defGetter(Navigator.prototype, 'deviceMemory', function() { return MEM_GB; });
    defGetter(Navigator.prototype, 'maxTouchPoints', function() { return MAX_TOUCH; });
    defGetter(Navigator.prototype, 'language', function() { return LANG; });
    defGetter(Navigator.prototype, 'languages', function() { return LANGS; });
    var uaDataObj = {
      brands: [
        { brand: 'Google Chrome', version: '131' },
        { brand: 'Chromium', version: '131' },
        { brand: 'Not_A Brand', version: '24' }
      ],
      mobile: !IS_DESKTOP,
      platform: ${JSON.stringify(platformClean)},
      getHighEntropyValues: function() {
        return Promise.resolve({
          brands: uaDataObj.brands,
          mobile: !IS_DESKTOP,
          platform: ${JSON.stringify(platformClean)},
          platformVersion: ${JSON.stringify(platformVersionClean)},
          architecture: IS_DESKTOP ? 'x86' : 'arm',
          bitness: '64',
          model: ${JSON.stringify(modelClean)},
          uaFullVersion: '131.0.6778.135'
        });
      },
      toJSON: function() { return { brands: uaDataObj.brands, mobile: !IS_DESKTOP, platform: ${JSON.stringify(platformClean)} }; }
    };
    defGetter(Navigator.prototype, 'userAgentData', function() { return uaDataObj; });
  }

  // 2. Screen & DPR parity
  if (typeof Screen !== 'undefined' && Screen.prototype) {
    defGetter(Screen.prototype, 'width', function() { return SCREEN_W; });
    defGetter(Screen.prototype, 'height', function() { return SCREEN_H; });
    defGetter(Screen.prototype, 'availWidth', function() { return SCREEN_W; });
    defGetter(Screen.prototype, 'availHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });
  }
  defGetter(window, 'devicePixelRatio', function() { return DPR; });
  defGetter(window, 'outerWidth', function() { return SCREEN_W; });
  defGetter(window, 'outerHeight', function() { return IS_DESKTOP ? SCREEN_H - 40 : VIEW_H; });

  // 3. Network & Battery parity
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

  // 4. WebGL & WebGPU vendor/renderer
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

  // 5. Canvas & Audio seeded noise (getChannelData + copyFromChannel + OfflineAudioContext)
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

  // 6. Smart codec variation (core MP4/AAC/WebM stay native) + SpeechSynthesis voices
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
})();
`;
}

module.exports = { buildContextStealthScript };
