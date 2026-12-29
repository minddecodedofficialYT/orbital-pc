'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function getCandidateExecutablePaths() {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    return [
      { label: 'Google Chrome', path: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), kind: 'CHROME' },
      { label: 'Google Chrome (x86)', path: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), kind: 'CHROME' },
      { label: 'Google Chrome (User)', path: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), kind: 'CHROME' },
      { label: 'Microsoft Edge', path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), kind: 'EDGE' },
      { label: 'Microsoft Edge (x64)', path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), kind: 'EDGE' },
      { label: 'Brave Browser', path: path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), kind: 'CHROME' },
    ];
  }
  return [
    { label: 'Google Chrome', path: '/usr/bin/google-chrome', kind: 'CHROME' },
    { label: 'Chromium', path: '/usr/bin/chromium', kind: 'CHROMIUM' },
    { label: 'Chromium Browser', path: '/usr/bin/chromium-browser', kind: 'CHROMIUM' },
  ];
}

function findPlaywrightCachedChromium() {
  try {
    const { chromium } = require('playwright-core');
    const exe = chromium.executablePath();
    if (exe && fs.existsSync(exe)) {
      return { label: 'Playwright Chromium', path: exe, kind: 'CHROMIUM' };
    }
  } catch {}
  return null;
}

function detectAvailableBrowser(preference = 'AUTO', customPath = '') {
  if (customPath && fs.existsSync(customPath)) {
    return { found: true, label: 'Custom Browser', path: customPath, kind: 'CUSTOM' };
  }
  const systemList = getCandidateExecutablePaths().filter((c) => fs.existsSync(c.path));
  const pw = findPlaywrightCachedChromium();
  const all = pw ? [...systemList, pw] : systemList;

  if (!all.length) {
    return { found: false, label: 'No Chromium/Chrome found', path: '', kind: 'NONE', all: [] };
  }

  let picked = all[0];
  if (preference === 'EDGE') {
    picked = all.find((x) => x.kind === 'EDGE') || picked;
  } else if (preference === 'CHROMIUM') {
    picked = all.find((x) => x.kind === 'CHROMIUM') || picked;
  } else if (preference === 'CHROME') {
    picked = all.find((x) => x.kind === 'CHROME') || picked;
  }
  return { found: true, ...picked, all };
}

function installPlaywrightChromium(onProgress) {
  return new Promise((resolve) => {
    const cli = require.resolve('playwright-core/cli');
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (d) => {
      const s = d.toString();
      output += s;
      onProgress?.(s.trim());
    });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      output += s;
      onProgress?.(s.trim());
    });
    child.on('close', (code) => {
      resolve({ ok: code === 0, code, output: output.slice(-1000) });
    });
    child.on('error', (err) => {
      resolve({ ok: false, code: -1, output: String(err) });
    });
  });
}

module.exports = {
  detectAvailableBrowser,
  installPlaywrightChromium,
};
