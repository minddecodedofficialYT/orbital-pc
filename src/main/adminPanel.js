'use strict';

const https = require('https');
const http = require('http');

const PC_ADMIN_API_URL = 'https://orbital.surajitunseen.in/pc-api.php';
const CURRENT_PC_VERSION_CODE = 1;
const MAX_BODY_CHARS = 512 * 1024;

function str(val) {
  return typeof val === 'string' ? val.trim() : (val === null || val === undefined ? '' : String(val).trim());
}

function firstStr(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const k of keys) {
    const v = str(obj[k]);
    if (v) return v;
  }
  return '';
}

function firstBool(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') {
      const low = v.trim().toLowerCase();
      if (low === 'true' || low === '1' || low === 'yes' || low === 'on') return true;
      if (low === 'false' || low === '0' || low === 'no' || low === 'off') return false;
    }
  }
  return null;
}

function firstInt(obj, keys) {
  if (!obj || typeof obj !== 'object') return 0;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return Math.trunc(n);
    }
  }
  return 0;
}

/**
 * Parses PC admin panel JSON (`pc-api.php`), supporting both nested and flat schemas.
 * Returns null if input is not valid JSON object.
 */
function parseAdminConfig(rawJson) {
  if (!rawJson || typeof rawJson !== 'string') return null;
  let root;
  try {
    root = JSON.parse(rawJson.trim());
  } catch {
    return null;
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return null;

  const obj = (root.data && typeof root.data === 'object' && !Array.isArray(root.data))
    ? root.data
    : (root.config && typeof root.config === 'object' && !Array.isArray(root.config))
      ? root.config
      : (root.result && typeof root.result === 'object' && !Array.isArray(root.result))
        ? root.result
        : root;

  const telegramUrl = firstStr(obj, ['telegramUrl', 'telegram_url', 'telegram']);
  const youtubeUrl = firstStr(obj, ['youtubeUrl', 'youtube_url', 'youtube']);

  const blockObj = (obj.versionBlock && typeof obj.versionBlock === 'object')
    ? obj.versionBlock
    : ((obj.version_block && typeof obj.version_block === 'object') ? obj.version_block : null);

  const blockedSet = new Set();
  const blockedArr = (blockObj && (blockObj.blockedVersionCodes || blockObj.blocked_version_codes))
    || obj.blockedVersionCodes
    || obj.blocked_version_codes;
  if (Array.isArray(blockedArr)) {
    for (const item of blockedArr) {
      const n = Math.trunc(Number(item));
      if (n > 0) blockedSet.add(n);
    }
  }
  const blockedText = firstStr(blockObj, ['blockedVersionCodesText', 'blockedCodes']) || firstStr(obj, ['blockedVersionCodesText']);
  if (blockedText) {
    blockedText.split(/[\s,;]+/).forEach((part) => {
      const n = Math.trunc(Number(part));
      if (n > 0) blockedSet.add(n);
    });
  }

  const blockEnabledFlag = firstBool(blockObj, ['enabled', 'active', 'show']) ?? firstBool(obj, ['versionBlockEnabled', 'blockOldVersions']);
  const minVersionCode = firstInt(blockObj, ['minVersionCode', 'min_version_code', 'minimumVersionCode']) || firstInt(obj, ['minVersionCode', 'min_version_code']);
  const blockEnabled = blockEnabledFlag !== null ? blockEnabledFlag : (minVersionCode > 0 || blockedSet.size > 0);

  const versionBlock = {
    enabled: blockEnabled,
    minVersionCode,
    blockedVersionCodes: Array.from(blockedSet),
    title: firstStr(blockObj, ['title', 'heading']) || firstStr(obj, ['versionBlockTitle']),
    message: firstStr(blockObj, ['message', 'body', 'text', 'description']) || firstStr(obj, ['versionBlockMessage']),
    downloadUrl: firstStr(blockObj, ['downloadUrl', 'download_url', 'url', 'updateUrl']) || firstStr(obj, ['versionBlockDownloadUrl', 'downloadUrl']),
    telegramUrl: firstStr(blockObj, ['telegramUrl', 'telegram_url', 'telegram']) || telegramUrl,
    youtubeUrl: firstStr(blockObj, ['youtubeUrl', 'youtube_url', 'youtube']) || youtubeUrl,
  };

  const maintObj = (obj.maintenance && typeof obj.maintenance === 'object') ? obj.maintenance : null;
  const maintenanceMessage = firstStr(maintObj, ['message', 'text', 'description']) || firstStr(obj, ['maintenanceMessage', 'maintenance_message']);
  const maintFlag = firstBool(maintObj, ['enabled', 'active', 'show']) ?? firstBool(obj, ['maintenanceEnabled', 'maintenance_enabled', 'maintenanceMode']);
  const maintenance = {
    enabled: maintFlag !== null ? maintFlag : Boolean(maintenanceMessage),
    message: maintenanceMessage,
  };

  const updObj = (obj.update && typeof obj.update === 'object')
    ? obj.update
    : ((obj.appUpdate && typeof obj.appUpdate === 'object') ? obj.appUpdate : null);
  const update = {
    versionCode: firstInt(updObj, ['versionCode', 'latestVersionCode', 'version_code', 'code']) || firstInt(obj, ['latestVersionCode', 'updateVersionCode', 'versionCode']),
    versionName: firstStr(updObj, ['versionName', 'version_name', 'version']) || firstStr(obj, ['latestVersionName', 'updateVersionName', 'versionName']),
    url: firstStr(updObj, ['url', 'downloadUrl', 'updateUrl', 'link']) || firstStr(obj, ['updateUrl', 'downloadUrl', 'update_url']),
    message: firstStr(updObj, ['message', 'notes', 'description', 'text']) || firstStr(obj, ['updateMessage', 'update_message']),
    force: firstBool(updObj, ['force', 'forceUpdate', 'mandatory']) ?? firstBool(obj, ['forceUpdate', 'force_update']) ?? true,
  };

  const notifObj = (obj.notification && typeof obj.notification === 'object') ? obj.notification : null;
  const notifTitle = firstStr(notifObj, ['title', 'heading']) || firstStr(obj, ['notificationTitle', 'notification_title']);
  const notifText = firstStr(notifObj, ['text', 'message', 'body', 'description']) || firstStr(obj, ['notificationText', 'notificationMessage', 'notification_message']);
  const notifFlag = firstBool(notifObj, ['enabled', 'active', 'show']) ?? firstBool(obj, ['notificationEnabled', 'notification_enabled', 'showNotification']);
  const notification = {
    enabled: notifFlag !== null ? notifFlag : Boolean(notifTitle || notifText),
    title: notifTitle,
    text: notifText,
    url: firstStr(notifObj, ['url', 'link', 'actionUrl']) || firstStr(obj, ['notificationUrl', 'notification_url']) || telegramUrl,
    seenKey: `${notifTitle}|${notifText}`,
  };

  return {
    fetchedAtMs: Date.now(),
    telegramUrl,
    youtubeUrl,
    versionBlock,
    maintenance,
    update,
    notification,
  };
}

/**
 * Evaluates blocking / gate priority strictly matching mobile:
 * 1) Version Block / Remote OFF
 * 2) Maintenance ON / Remote OFF
 * 3) Force Update (update.versionCode > currentVersionCode, no skip/close allowed)
 */
function evaluateAdminGate(adminConfig, currentVersionCode = CURRENT_PC_VERSION_CODE) {
  if (!adminConfig) {
    return { mode: 'ALLOW', shouldStopBackground: false, title: '', message: '', downloadUrl: '' };
  }

  const vb = adminConfig.versionBlock || {};
  const isVerBlocked = Boolean(vb.enabled) && (
    (vb.minVersionCode > 0 && currentVersionCode < vb.minVersionCode) ||
    (Array.isArray(vb.blockedVersionCodes) && vb.blockedVersionCodes.includes(currentVersionCode))
  );
  if (isVerBlocked) {
    return {
      mode: 'BLOCKED',
      shouldStopBackground: true,
      title: vb.title || 'Version Blocked',
      message: vb.message || `This Orbital PC build (v${currentVersionCode}) is no longer supported. Please download the latest version.`,
      downloadUrl: vb.downloadUrl || (adminConfig.update && adminConfig.update.url) || '',
    };
  }

  const maint = adminConfig.maintenance || {};
  if (maint.enabled) {
    return {
      mode: 'MAINTENANCE',
      shouldStopBackground: true,
      title: 'Maintenance Mode',
      message: maint.message || 'Orbital PC is temporarily paused for maintenance. Please check back soon.',
      downloadUrl: '',
    };
  }

  const upd = adminConfig.update || {};
  if (Number(upd.versionCode || 0) > currentVersionCode) {
    return {
      mode: 'FORCE_UPDATE',
      shouldStopBackground: false,
      title: `Update Required${upd.versionName ? ` (${upd.versionName})` : ''}`,
      message: upd.message || 'A required update for Orbital PC is available. Update now to continue using the app.',
      downloadUrl: upd.url || '',
    };
  }

  return { mode: 'ALLOW', shouldStopBackground: false, title: '', message: '', downloadUrl: '' };
}

function fetchPcAdminConfig(url = PC_ADMIN_API_URL, timeoutMs = 10000) {
  return new Promise((resolve) => {
    try {
      const sep = url.includes('?') ? '&' : '?';
      const targetUrl = `${url}${sep}t=${Date.now()}`;
      const u = new URL(targetUrl);
      const client = u.protocol === 'https:' ? https : http;
      const req = client.get(u, {
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
          'User-Agent': `Orbital-PC/${CURRENT_PC_VERSION_CODE}`,
        },
      }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, config: null, error: `HTTP ${res.statusCode}` });
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < MAX_BODY_CHARS) body += chunk;
        });
        res.on('end', () => {
          const parsed = parseAdminConfig(body);
          if (!parsed) {
            resolve({ ok: false, config: null, error: 'Invalid admin JSON' });
          } else {
            resolve({ ok: true, config: parsed, error: '' });
          }
        });
      });
      req.on('error', (err) => resolve({ ok: false, config: null, error: err.message || 'Network error' }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, config: null, error: 'Request timed out' });
      });
    } catch (err) {
      resolve({ ok: false, config: null, error: err.message || 'Fetch failed' });
    }
  });
}

module.exports = {
  PC_ADMIN_API_URL,
  CURRENT_PC_VERSION_CODE,
  parseAdminConfig,
  evaluateAdminGate,
  fetchPcAdminConfig,
};
