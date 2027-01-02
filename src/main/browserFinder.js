'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function findNamedBinaryRecursive(dir, targetNames, maxDepth = 4) {
  if (!dir || maxDepth < 0 || !fs.existsSync(dir)) return '';
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  const want = new Set(targetNames.map((n) => n.toLowerCase()));
  for (const entry of entries) {
    if (entry.isFile() && want.has(entry.name.toLowerCase())) {
      return path.join(dir, entry.name);
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const hit = findNamedBinaryRecursive(path.join(dir, entry.name), targetNames, maxDepth - 1);
      if (hit) return hit;
    }
  }
  return '';
}

function findChromeExeRecursive(dir, maxDepth = 4) {
  const targetNames = process.platform === 'win32' ? ['chrome.exe'] : ['chrome'];
  return findNamedBinaryRecursive(dir, targetNames, maxDepth);
}

function findHeadlessShellExeRecursive(dir, maxDepth = 4) {
  const targetNames = process.platform === 'win32'
    ? ['chrome-headless-shell.exe', 'headless_shell.exe']
    : ['chrome-headless-shell', 'headless_shell'];
  return findNamedBinaryRecursive(dir, targetNames, maxDepth);
}

function findDedicatedBundledBrowser() {
  const roots = [
    process.resourcesPath ? path.join(process.resourcesPath, 'browsers') : '',
    path.join(__dirname, '../../.bundled-browsers'),
  ].filter(Boolean);
  for (const r of roots) {
    const exe = findChromeExeRecursive(r, 4);
    const headlessExe = findHeadlessShellExeRecursive(r, 4);
    if ((exe && fs.existsSync(exe)) || (headlessExe && fs.existsSync(headlessExe))) {
      return {
        label: 'Orbital Dedicated Chromium (Isolated)',
        path: (exe && fs.existsSync(exe)) ? exe : headlessExe,
        headlessPath: (headlessExe && fs.existsSync(headlessExe)) ? headlessExe : '',
        kind: 'BUNDLED',
      };
    }
  }
  return null;
}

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
  const bundled = findDedicatedBundledBrowser();
  const pw = findPlaywrightCachedChromium();
  const systemList = getCandidateExecutablePaths().filter((c) => fs.existsSync(c.path));
  const all = [bundled, pw, ...systemList].filter(Boolean);

  if (!all.length) {
    return { found: false, label: 'No Chromium/Chrome found', path: '', kind: 'NONE', all: [] };
  }

  let picked = all[0]; // Prefer Orbital Dedicated Bundled Chromium first!
  if (preference === 'EDGE') {
    picked = all.find((x) => x.kind === 'EDGE') || picked;
  } else if (preference === 'CHROMIUM') {
    picked = all.find((x) => x.kind === 'BUNDLED' || x.kind === 'CHROMIUM') || picked;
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
  findChromeExeRecursive,
  findHeadlessShellExeRecursive,
  findDedicatedBundledBrowser,
  detectAvailableBrowser,
  installPlaywrightChromium,
};
