const fs = require('fs');
const path = require('path');

const ROOT_DIR = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const DEFAULT_DOWNLOAD_DIR = path.join(ROOT_DIR, 'downloads');

const DEFAULT_CONFIG = {
  domain: '',
  remix_userid: '',
  remix_userkey: '',
  proxyEnabled: false,
  proxyUrl: '',
  downloadDir: DEFAULT_DOWNLOAD_DIR,
  formatPriority: ['epub', 'azw3', 'mobi', 'pdf'],
  language: 'chinese',
};

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function normalizeDomain(domain) {
  if (!domain || typeof domain !== 'string') return '';
  let d = domain.trim();
  if (!d) return '';
  if (!/^https?:\/\//i.test(d)) {
    d = 'https://' + d;
  }
  return d.replace(/\/+$/, '');
}

function normalizeFormatPriority(input) {
  if (Array.isArray(input)) {
    const cleaned = input
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : [...DEFAULT_CONFIG.formatPriority];
  }
  if (typeof input === 'string') {
    const cleaned = input
      .split(/[,，\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : [...DEFAULT_CONFIG.formatPriority];
  }
  return [...DEFAULT_CONFIG.formatPriority];
}

function loadConfig() {
  ensureDir(DATA_DIR);
  let saved = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
      saved = JSON.parse(raw);
    } catch (err) {
      console.error('[config] 读取 config.json 失败，使用默认配置:', err.message);
    }
  }
  const merged = {
    ...DEFAULT_CONFIG,
    ...saved,
  };
  merged.domain = normalizeDomain(merged.domain);
  merged.formatPriority = normalizeFormatPriority(merged.formatPriority);
  merged.downloadDir = merged.downloadDir
    ? path.resolve(merged.downloadDir)
    : DEFAULT_DOWNLOAD_DIR;

  try {
    ensureDir(merged.downloadDir);
  } catch (err) {
    console.error('[config] 创建下载目录失败:', merged.downloadDir, err.message);
  }

  return merged;
}

function saveConfig(partial) {
  const current = loadConfig();
  const next = {
    ...current,
    ...partial,
  };
  next.domain = normalizeDomain(next.domain);
  next.remix_userid = String(next.remix_userid || '').trim();
  next.remix_userkey = String(next.remix_userkey || '').trim();
  next.proxyEnabled = Boolean(next.proxyEnabled);
  next.proxyUrl = String(next.proxyUrl || '').trim();
  next.language = String(next.language ?? '').trim().toLowerCase();
  next.formatPriority = normalizeFormatPriority(next.formatPriority);
  next.downloadDir = next.downloadDir
    ? path.resolve(String(next.downloadDir).trim())
    : DEFAULT_DOWNLOAD_DIR;

  ensureDir(DATA_DIR);
  ensureDir(next.downloadDir);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  CONFIG_PATH,
  DEFAULT_DOWNLOAD_DIR,
  loadConfig,
  saveConfig,
  normalizeDomain,
  ensureDir,
};
