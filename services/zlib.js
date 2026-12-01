const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { loadConfig, ensureDir } = require('./config');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

function createAgent(proxyUrl) {
  if (!proxyUrl) return undefined;
  const lower = proxyUrl.toLowerCase();
  if (lower.startsWith('socks://') || lower.startsWith('socks4://') || lower.startsWith('socks5://') || lower.startsWith('socks5h://')) {
    return new SocksProxyAgent(proxyUrl);
  }
  return new HttpsProxyAgent(proxyUrl);
}

function createClient(configOverride) {
  const cfg = configOverride ? { ...loadConfig(), ...configOverride } : loadConfig();
  if (!cfg.domain) {
    const err = new Error('请先在设置中填写 Z-Library 专属域名');
    err.code = 'MISSING_DOMAIN';
    throw err;
  }

  const headers = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };

  if (cfg.remix_userid && cfg.remix_userkey) {
    headers.Cookie = `remix_userid=${cfg.remix_userid}; remix_userkey=${cfg.remix_userkey}`;
  }

  const axiosConfig = {
    baseURL: cfg.domain,
    timeout: 30000,
    headers,
    proxy: false,
    validateStatus: () => true,
  };

  if (cfg.proxyEnabled && cfg.proxyUrl) {
    const agent = createAgent(cfg.proxyUrl);
    axiosConfig.httpAgent = agent;
    axiosConfig.httpsAgent = agent;
  }

  return { client: axios.create(axiosConfig), cfg };
}

function classifyNetworkError(err, cfg) {
  const code = err.code || '';
  const msg = err.message || '';
  if (code === 'ECONNREFUSED') {
    if (cfg && cfg.proxyEnabled && cfg.proxyUrl) {
      return `无法连接到本地代理 (${cfg.proxyUrl})，请检查代理软件是否已启动且端口正确`;
    }
    return `连接被拒绝 (${cfg?.domain || ''})，请检查域名是否正确或是否需要开启代理`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `域名解析失败 (${cfg?.domain || ''})，请检查专属域名是否拼写正确或尝试开启代理`;
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || msg.includes('timeout')) {
    return '请求超时，请检查网络连接或本地代理是否可用';
  }
  if (code === 'ECONNRESET' || msg.includes('socket hang up')) {
    return '连接被重置，可能是域名无法直连或代理节点不稳定';
  }
  if (msg.includes('certificate') || code.includes('CERT')) {
    return `SSL 证书校验失败，请确认域名 ${cfg?.domain || ''} 是否有效`;
  }
  return `网络请求失败：${msg}`;
}

function ensureJsonResponse(res, contextLabel) {
  if (typeof res.data === 'string') {
    const preview = res.data.slice(0, 120).replace(/\s+/g, ' ');
    console.error(`[zlib] ${contextLabel} 返回非 JSON (HTTP ${res.status}): ${preview}`);
    if (res.status === 403 || preview.toLowerCase().includes('cloudflare') || preview.toLowerCase().includes('just a moment')) {
      throw new Error('触发了站点防护/人机验证（返回了 HTML 页面），请更换代理节点或检查专属域名');
    }
    if (res.status === 404) {
      throw new Error('接口返回 404，当前专属域名可能已失效，请更换最新的 Z-Library 专属域名');
    }
    throw new Error(`站点返回了非 JSON 内容（HTTP ${res.status}），可能是域名失效、未登录或被防护拦截`);
  }
  if (!res.data || typeof res.data !== 'object') {
    throw new Error(`接口返回空响应（HTTP ${res.status}）`);
  }
  return res.data;
}

function isQuotaError(status, data) {
  if (status === 429) return true;
  const text = JSON.stringify(data || '').toLowerCase();
  return (
    text.includes('daily limit') ||
    text.includes('limit reached') ||
    text.includes('downloads limit') ||
    text.includes('quota') ||
    text.includes('今日下载') ||
    text.includes('24 hours')
  );
}

async function login(email, password, configOverride) {
  const { client, cfg } = createClient(configOverride);
  const params = new URLSearchParams();
  params.append('email', email);
  params.append('password', password);

  let res;
  try {
    res = await client.post('/eapi/user/login', params.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });
  } catch (err) {
    throw new Error(classifyNetworkError(err, cfg));
  }

  const data = ensureJsonResponse(res, 'login');
  console.log(`[zlib] login HTTP ${res.status}, success=${data.success}`);

  if (!data.success || !data.user) {
    throw new Error(data.error || data.message || '邮箱或密码错误，登录失败');
  }

  const userid = String(data.user.id || data.user.remix_userid || '');
  const userkey = String(data.user.remix_userkey || '');
  if (!userid || !userkey) {
    throw new Error('登录响应中未包含 remix_userid / remix_userkey，请改用浏览器 Cookie 方式填写');
  }

  return {
    remix_userid: userid,
    remix_userkey: userkey,
    user: data.user,
  };
}

async function getProfile(configOverride) {
  const { client, cfg } = createClient(configOverride);
  if (!cfg.remix_userid || !cfg.remix_userkey) {
    throw new Error('尚未配置 remix_userid 和 remix_userkey，请在设置中填写凭证或使用邮箱登录');
  }

  let res;
  try {
    res = await client.get('/eapi/user/profile');
  } catch (err) {
    throw new Error(classifyNetworkError(err, cfg));
  }

  const data = ensureJsonResponse(res, 'profile');
  console.log(`[zlib] profile HTTP ${res.status}, success=${data.success}`);

  if (!data.success || !data.user) {
    const errMsg = data.error || data.message || '';
    if (res.status === 401 || res.status === 403 || errMsg.toLowerCase().includes('auth') || errMsg.toLowerCase().includes('login')) {
      throw new Error('登录凭证已过期或无效，请重新获取 remix_userid 和 remix_userkey');
    }
    throw new Error(errMsg || `获取账号信息失败（HTTP ${res.status}），请检查凭证是否有效`);
  }

  const user = data.user;
  const downloadsToday = Number(user.downloads_today ?? user.downloadsToday ?? 0);
  const downloadsLimit = Number(user.downloads_limit ?? user.downloadsLimit ?? 10);
  const downloadsRemaining = Math.max(0, downloadsLimit - downloadsToday);

  return {
    ok: true,
    id: user.id,
    email: user.email || '',
    name: user.name || user.email || `User #${user.id}`,
    downloadsToday,
    downloadsLimit,
    downloadsRemaining,
  };
}

async function searchBook(query, configOverride) {
  const { client, cfg } = createClient(configOverride);
  const params = new URLSearchParams();
  params.append('message', query);
  params.append('limit', '10');

  if (cfg.language && cfg.language !== 'all' && cfg.language !== 'any') {
    params.append('languages[]', cfg.language);
  }

  let res;
  try {
    res = await client.post('/eapi/book/search', params.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });
  } catch (err) {
    throw new Error(classifyNetworkError(err, cfg));
  }

  const data = ensureJsonResponse(res, `search("${query}")`);
  console.log(`[zlib] search "${query}" -> HTTP ${res.status}, count=${Array.isArray(data.books) ? data.books.length : 0}`);

  if (data.success === 0 && data.error) {
    throw new Error(data.error);
  }

  const rawBooks = Array.isArray(data.books) ? data.books : [];
  return rawBooks.map((b) => ({
    id: String(b.id),
    hash: String(b.hash || ''),
    title: String(b.title || '').trim(),
    author: String(b.author || '').trim(),
    year: b.year ? String(b.year) : '',
    publisher: String(b.publisher || '').trim(),
    extension: String(b.extension || '').trim().toLowerCase(),
    filesizeString: String(b.filesizeString || b.filesize || '').trim(),
    language: String(b.language || '').trim(),
  }));
}

function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

function buildUniqueFilePath(dir, title, author, extension) {
  const cleanTitle = sanitizeFilename(title) || 'untitled';
  const cleanAuthor = sanitizeFilename(author);
  const cleanExt = sanitizeFilename(extension || 'bin').toLowerCase();
  const baseName = cleanAuthor ? `${cleanTitle} - ${cleanAuthor}` : cleanTitle;

  let candidate = path.join(dir, `${baseName}.${cleanExt}`);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${baseName} (${counter}).${cleanExt}`);
    counter += 1;
  }
  return candidate;
}

async function downloadBook(book, configOverride) {
  const { client, cfg } = createClient(configOverride);
  ensureDir(cfg.downloadDir);

  let metaRes;
  try {
    metaRes = await client.get(`/eapi/book/${book.id}/${book.hash}/file`);
  } catch (err) {
    throw new Error(classifyNetworkError(err, cfg));
  }

  const metaData = ensureJsonResponse(metaRes, `file(${book.id})`);
  console.log(`[zlib] file meta (${book.id}) -> HTTP ${metaRes.status}, success=${metaData.success}`);

  if (isQuotaError(metaRes.status, metaData)) {
    const err = new Error('已达到今日下载上限（Daily limit reached）');
    err.code = 'QUOTA_EXCEEDED';
    throw err;
  }

  if (!metaData.success || !metaData.file || !metaData.file.downloadLink) {
    const msg = metaData.error || metaData.message || '未能获取电子书下载直链';
    if (isQuotaError(metaRes.status, msg)) {
      const err = new Error('已达到今日下载上限（Daily limit reached）');
      err.code = 'QUOTA_EXCEEDED';
      throw err;
    }
    throw new Error(msg);
  }

  const downloadLink = metaData.file.downloadLink;
  const finalExt = book.extension || metaData.file.extension || 'epub';
  const targetPath = buildUniqueFilePath(cfg.downloadDir, book.title, book.author, finalExt);
  const tempPath = `${targetPath}.${Date.now()}.part`;

  const streamAxiosCfg = {
    method: 'GET',
    url: downloadLink,
    responseType: 'stream',
    timeout: 120000,
    maxRedirects: 10,
    proxy: false,
    headers: {
      'User-Agent': USER_AGENT,
      Cookie: cfg.remix_userid && cfg.remix_userkey
        ? `remix_userid=${cfg.remix_userid}; remix_userkey=${cfg.remix_userkey}`
        : undefined,
    },
  };

  if (cfg.proxyEnabled && cfg.proxyUrl) {
    const agent = createAgent(cfg.proxyUrl);
    streamAxiosCfg.httpAgent = agent;
    streamAxiosCfg.httpsAgent = agent;
  }

  let fileRes;
  try {
    fileRes = await axios(streamAxiosCfg);
  } catch (err) {
    throw new Error(`下载文件流失败：${classifyNetworkError(err, cfg)}`);
  }

  if (fileRes.status === 429) {
    const err = new Error('已达到今日下载上限（HTTP 429）');
    err.code = 'QUOTA_EXCEEDED';
    throw err;
  }

  if (fileRes.status < 200 || fileRes.status >= 300) {
    throw new Error(`下载直链返回异常状态码 HTTP ${fileRes.status}`);
  }

  await new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(tempPath);
    fileRes.data.pipe(writer);
    let settled = false;
    const cleanupAndReject = (err) => {
      if (settled) return;
      settled = true;
      writer.destroy();
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch (_) {}
      reject(err);
    };
    fileRes.data.on('error', cleanupAndReject);
    writer.on('error', cleanupAndReject);
    writer.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });

  // Re-check uniqueness right before rename in case of race
  const safeFinalPath = fs.existsSync(targetPath)
    ? buildUniqueFilePath(cfg.downloadDir, book.title, book.author, finalExt)
    : targetPath;

  fs.renameSync(tempPath, safeFinalPath);
  return {
    filePath: safeFinalPath,
    fileName: path.basename(safeFinalPath),
  };
}

module.exports = {
  login,
  getProfile,
  searchBook,
  downloadBook,
  sanitizeFilename,
};
