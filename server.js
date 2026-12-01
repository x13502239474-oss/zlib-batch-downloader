const path = require('path');
const { execFile } = require('child_process');
const express = require('express');
const { loadConfig, saveConfig, ensureDir } = require('./services/config');
const zlib = require('./services/zlib');
const queue = require('./services/queue');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3456;

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Config & Auth ----------
app.get('/api/config', (req, res) => {
  try {
    const cfg = loadConfig();
    res.json({ ok: true, config: cfg });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/config', (req, res) => {
  try {
    const saved = saveConfig(req.body || {});
    res.json({ ok: true, config: saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password, domain, proxyEnabled, proxyUrl } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ ok: false, error: '请填写邮箱和密码' });
    }
    const override = {};
    if (domain !== undefined) override.domain = domain;
    if (proxyEnabled !== undefined) override.proxyEnabled = Boolean(proxyEnabled);
    if (proxyUrl !== undefined) override.proxyUrl = proxyUrl;

    const result = await zlib.login(email, password, override);
    const saved = saveConfig({
      ...override,
      remix_userid: result.remix_userid,
      remix_userkey: result.remix_userkey,
    });
    res.json({
      ok: true,
      remix_userid: result.remix_userid,
      remix_userkey: result.remix_userkey,
      config: saved,
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/profile', async (req, res) => {
  try {
    const profile = await zlib.getProfile();
    res.json({ ok: true, profile });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ---------- Batch Search ----------
app.post('/api/search-batch', async (req, res) => {
  try {
    const { text } = req.body || {};
    const status = await queue.startBatchSearch(text);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/search-batch/status', (req, res) => {
  res.json({ ok: true, status: queue.getSearchStatus() });
});

app.post('/api/search-batch/cancel', (req, res) => {
  queue.cancelBatchSearch();
  res.json({ ok: true, status: queue.getSearchStatus() });
});

// ---------- Download Queue ----------
app.get('/api/queue', (req, res) => {
  res.json({ ok: true, queue: queue.getQueueState() });
});

app.post('/api/queue/add', (req, res) => {
  try {
    const { books } = req.body || {};
    const result = queue.addToQueue(books);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/queue/start', async (req, res) => {
  try {
    const state = await queue.startDownload();
    res.json({ ok: true, queue: state });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/queue/pause', (req, res) => {
  const state = queue.pauseDownload();
  res.json({ ok: true, queue: state });
});

app.post('/api/queue/retry-failed', (req, res) => {
  const result = queue.retryFailed();
  res.json({ ok: true, ...result });
});

app.post('/api/queue/clear-completed', (req, res) => {
  const result = queue.clearCompleted();
  res.json({ ok: true, ...result });
});

app.delete('/api/queue/:id', (req, res) => {
  try {
    const state = queue.deleteItem(req.params.id);
    res.json({ ok: true, queue: state });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ---------- Open Local Folder ----------
app.post('/api/open-folder', (req, res) => {
  try {
    const cfg = loadConfig();
    ensureDir(cfg.downloadDir);
    const target = cfg.downloadDir;

    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'explorer';
      args = [target];
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = [target];
    } else {
      cmd = 'xdg-open';
      args = [target];
    }

    execFile(cmd, args, (err) => {
      if (err && process.platform !== 'win32') {
        console.error('[open-folder] 打开目录失败:', err.message);
      }
    });
    res.json({ ok: true, path: target });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Ensure default directories exist on startup
loadConfig();

app.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`\n  Z-Library 书单批量下载工具已启动`);
  console.log(`  本地访问地址: ${url}`);
  console.log(`  （关闭本窗口即可停止服务）\n`);

  if (!process.env.NO_OPEN_BROWSER) {
    if (process.platform === 'win32') {
      execFile('cmd', ['/c', 'start', '', url], () => {});
    } else if (process.platform === 'darwin') {
      execFile('open', [url], () => {});
    } else {
      execFile('xdg-open', [url], () => {});
    }
  }
});
