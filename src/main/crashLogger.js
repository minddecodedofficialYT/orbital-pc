'use strict';

const fs = require('fs');
const path = require('path');

const CRASH_LOG_FILENAME = 'orbital_last_crash.txt';
const MAX_LOG_CHARS = 24000;
const MAX_BREADCRUMBS = 20;

class CrashLogger {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, CRASH_LOG_FILENAME);
    this.breadcrumbs = [];
    this.installed = false;
  }

  recordAction(action) {
    const clean = String(action || '').trim();
    if (!clean) return;
    this.breadcrumbs.push(`[${new Date().toISOString()}] ${clean}`);
    if (this.breadcrumbs.length > MAX_BREADCRUMBS) {
      this.breadcrumbs.shift();
    }
  }

  recordError(kind, source, err) {
    try {
      const timeIso = new Date().toISOString();
      const msg = err && err.stack ? err.stack : String(err && err.message ? err.message : err);
      const trail = this.breadcrumbs.length ? `\nRecent Actions:\n  - ${this.breadcrumbs.join('\n  - ')}` : '';
      const entry = `=== ${kind} ===\nTime: ${timeIso}\nSource: ${source}\n${msg}${trail}\n\n`;

      fs.mkdirSync(this.dataDir, { recursive: true });
      let existing = '';
      if (fs.existsSync(this.filePath)) {
        existing = fs.readFileSync(this.filePath, 'utf8');
      }
      const next = (entry + existing).slice(0, MAX_LOG_CHARS);
      fs.writeFileSync(this.filePath, next, 'utf8');
    } catch {}
  }

  installProcessHandlers() {
    if (this.installed) return;
    this.installed = true;
    process.on('uncaughtException', (err) => {
      this.recordError('UNCAUGHT EXCEPTION', 'MainProcess', err);
    });
    process.on('unhandledRejection', (reason) => {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      this.recordError('UNHANDLED REJECTION', 'Promise', err);
    });
  }

  readCrashLog() {
    try {
      if (!fs.existsSync(this.filePath)) return '';
      return fs.readFileSync(this.filePath, 'utf8');
    } catch {
      return '';
    }
  }

  clearCrashLog() {
    try {
      if (fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath);
      return true;
    } catch {
      return false;
    }
  }
}

module.exports = {
  CRASH_LOG_FILENAME,
  CrashLogger,
};
