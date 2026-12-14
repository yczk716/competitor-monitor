/**
 * lib/browser.js —— 浏览器可执行文件定位与 Playwright 公共参数（供七麦登录脚本使用）
 */
const fs = require('fs');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

/** 浏览器可执行文件候选（按优先级尝试） */
const EDGE_CANDIDATES = [
  process.env.CM_EDGE_PATH,

  // ---- Windows: Edge ----
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  process.env.LOCALAPPDATA
    ? pathJoin(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    : '',
  process.env['ProgramFiles(x86)']
    ? pathJoin(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    : '',

  // ---- Linux: Chrome / Chromium ----
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/local/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  '/snap/bin/chromium',

  // ---- macOS ----
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);

function pathJoin(...parts) {
  return require('path').join(...parts);
}

function findEdge() {
  for (const p of EDGE_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return '';
}

const EDGE_EXE = findEdge();

function loadPlaywright() {
  for (const mod of ['playwright', 'playwright-core']) {
    try { return require(mod); } catch (e) { /* try next */ }
  }
  throw new Error('未找到 playwright / playwright-core，请先执行 npm install');
}

function platformArgs() {
  if (IS_WIN) return ['--disable-blink-features=AutomationControlled'];
  return [
    '--disable-blink-features=AutomationControlled',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
  ];
}

module.exports = {
  EDGE_EXE,
  IS_WIN,
  IS_MAC,
  findEdge,
  loadPlaywright,
  platformArgs,
  EDGE_CANDIDATES,
};
