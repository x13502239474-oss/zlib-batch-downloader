const $ = (id) => document.getElementById(id);

let searchPollTimer = null;
let queuePollTimer = null;
let searchResults = [];
// Map<groupIndex, bookId | null> (null means skipped)
const userSelections = new Map();

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBadgeClass(ext) {
  const e = String(ext || '').toLowerCase();
  if (e === 'epub') return 'fmt-badge fmt-epub';
  if (e === 'azw3' || e === 'mobi') return 'fmt-badge fmt-azw3';
  if (e === 'pdf') return 'fmt-badge fmt-pdf';
  return 'fmt-badge';
}

// ---------- Config & Profile ----------
async function loadConfig() {
  try {
    const { config } = await api('/api/config');
    $('cfgDomain').value = config.domain || '';
    $('cfgUserId').value = config.remix_userid || '';
    $('cfgUserKey').value = config.remix_userkey || '';
    $('cfgProxyEnabled').checked = Boolean(config.proxyEnabled);
    $('cfgProxyUrl').value = config.proxyUrl || '';
    $('cfgDownloadDir').value = config.downloadDir || '';
    $('cfgFormatPriority').value = Array.isArray(config.formatPriority)
      ? config.formatPriority.join(', ')
      : 'epub, azw3, mobi, pdf';
    $('cfgLanguage').value = config.language ?? 'chinese';

    $('downloadDirDisplay').textContent = config.downloadDir || '';
    $('downloadDirDisplay').parentElement.title = config.downloadDir || '';

    if (!config.domain || !config.remix_userid || !config.remix_userkey) {
      $('settingsPanel').classList.remove('hidden');
      setConnectionUI('idle', '待配置');
    } else {
      refreshProfile(true);
    }
  } catch (err) {
    showToast('加载配置失败：' + err.message);
  }
}

function setConnectionUI(state, text, quotaStr) {
  const pill = $('connStatus');
  const dot = pill.querySelector('.dot');
  dot.className = 'dot ' + (state === 'ok' ? 'dot-ok' : state === 'err' ? 'dot-err' : 'dot-idle');
  $('connStatusText').textContent = text;
  if (quotaStr !== undefined) {
    $('quotaText').textContent = quotaStr;
  }
}

function setSettingsMsg(text, type = '') {
  const el = $('settingsMsg');
  el.textContent = text;
  el.className = 'settings-msg ' + type;
}

async function saveConfigFromForm() {
  const payload = {
    domain: $('cfgDomain').value.trim(),
    remix_userid: $('cfgUserId').value.trim(),
    remix_userkey: $('cfgUserKey').value.trim(),
    proxyEnabled: $('cfgProxyEnabled').checked,
    proxyUrl: $('cfgProxyUrl').value.trim(),
    downloadDir: $('cfgDownloadDir').value.trim(),
    formatPriority: $('cfgFormatPriority').value.trim(),
    language: $('cfgLanguage').value,
  };
  const { config } = await api('/api/config', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  $('cfgDomain').value = config.domain;
  $('cfgDownloadDir').value = config.downloadDir;
  $('downloadDirDisplay').textContent = config.downloadDir;
  $('downloadDirDisplay').parentElement.title = config.downloadDir;
  return config;
}

async function refreshProfile(silent = false) {
  setConnectionUI('idle', '检测中...');
  try {
    const { profile } = await api('/api/profile');
    setConnectionUI(
      'ok',
      `已连接 (${profile.name})`,
      `今日剩余：${profile.downloadsRemaining} / ${profile.downloadsLimit}`
    );
    if (!silent) {
      setSettingsMsg(
        `连接成功！今日已下载 ${profile.downloadsToday} / ${profile.downloadsLimit}，剩余 ${profile.downloadsRemaining} 次`,
        'ok'
      );
      showToast('连接成功，额度已刷新');
    }
  } catch (err) {
    setConnectionUI('err', '连接异常', '今日剩余：-- / --');
    if (!silent) {
      setSettingsMsg(err.message, 'err');
      showToast(err.message);
    }
  }
}

// ---------- Batch Search ----------
async function startSearch() {
  const text = $('booklistInput').value.trim();
  if (!text) {
    showToast('请先粘贴书单内容');
    return;
  }
  try {
    userSelections.clear();
    searchResults = [];
    renderSearchResults();
    await api('/api/search-batch', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    pollSearchStatus();
  } catch (err) {
    showToast(err.message);
  }
}

async function cancelSearch() {
  try {
    await api('/api/search-batch/cancel', { method: 'POST' });
    showToast('已请求取消搜索');
  } catch (err) {
    showToast(err.message);
  }
}

async function pollSearchStatus() {
  clearTimeout(searchPollTimer);
  try {
    const { status } = await api('/api/search-batch/status');
    updateSearchProgressUI(status);

    // Sync new results into userSelections without overwriting user manual picks
    if (Array.isArray(status.results)) {
      const prevLen = searchResults.length;
      searchResults = status.results;
      for (const item of searchResults) {
        if (!userSelections.has(item.index)) {
          userSelections.set(item.index, item.selectedBookId || null);
        }
      }
      if (searchResults.length !== prevLen || !status.running) {
        renderSearchResults();
      }
    }

    if (status.running) {
      searchPollTimer = setTimeout(pollSearchStatus, 1000);
    }
  } catch (err) {
    console.error('pollSearchStatus error:', err);
  }
}

function updateSearchProgressUI(status) {
  const wrap = $('searchProgressWrap');
  const btnStart = $('btnStartSearch');
  const btnCancel = $('btnCancelSearch');

  if (status.total > 0) {
    wrap.classList.remove('hidden');
    const pct = Math.min(100, Math.round((status.current / status.total) * 100));
    $('searchProgressFill').style.width = `${pct}%`;
    $('searchProgressPct').textContent = `${pct}%`;
    if (status.running) {
      $('searchProgressText').textContent = `正在搜索第 ${status.current} / ${status.total} 本：${status.currentQuery}`;
    } else if (status.cancelled) {
      $('searchProgressText').textContent = `已取消搜索（已完成 ${status.results.length} / ${status.total} 本）`;
    } else {
      $('searchProgressText').textContent = `搜索完成（共 ${status.results.length} 本）`;
    }
  }

  btnStart.disabled = status.running;
  btnCancel.classList.toggle('hidden', !status.running);
}

function renderSearchResults() {
  const container = $('searchResultsContainer');
  if (!searchResults.length) {
    container.innerHTML = '';
    updateFloatingBar();
    return;
  }

  container.innerHTML = searchResults
    .map((group) => {
      const chosenId = userSelections.get(group.index);
      const isSkipped = !chosenId;

      let bodyHtml = '';
      if (group.status === 'error') {
        bodyHtml = `<div class="result-error">搜索失败：${escapeHtml(group.error)}</div>`;
      } else if (!group.candidates || group.candidates.length === 0) {
        bodyHtml = `<div class="result-empty">未找到匹配结果</div>`;
      } else {
        bodyHtml = `<div class="candidate-list">${group.candidates
          .map((book) => {
            const checked = chosenId === book.id;
            const metaParts = [
              book.author || '未知作者',
              book.year || '',
              book.publisher || '',
              book.filesizeString || '',
              book.language || '',
            ].filter(Boolean);

            return `
              <label class="candidate-card ${checked ? 'selected' : ''}" data-group="${group.index}" data-book="${escapeHtml(book.id)}">
                <input type="radio" name="group-${group.index}" value="${escapeHtml(book.id)}" ${checked ? 'checked' : ''} />
                <div class="candidate-body">
                  <div class="candidate-title-row">
                    <span class="${fmtBadgeClass(book.extension)}">${escapeHtml(book.extension || '?')}</span>
                    <span class="candidate-title">${escapeHtml(book.title)}</span>
                  </div>
                  <div class="candidate-meta">${escapeHtml(metaParts.join(' · '))}</div>
                </div>
              </label>
            `;
          })
          .join('')}</div>`;
      }

      return `
        <div class="result-group">
          <div class="result-group-header">
            <span class="result-query">${group.index + 1}. ${escapeHtml(group.query)}</span>
            ${
              group.candidates && group.candidates.length > 0
                ? `<label class="skip-toggle">
                    <input type="checkbox" class="skip-checkbox" data-group="${group.index}" ${isSkipped ? 'checked' : ''} />
                    <span>跳过此书</span>
                  </label>`
                : ''
            }
          </div>
          ${bodyHtml}
        </div>
      `;
    })
    .join('');

  // Bind radio & skip listeners
  container.querySelectorAll('input[type="radio"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      const card = e.target.closest('.candidate-card');
      const gIdx = Number(card.dataset.group);
      const bookId = card.dataset.book;
      userSelections.set(gIdx, bookId);
      renderSearchResults();
    });
  });

  container.querySelectorAll('.skip-checkbox').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const gIdx = Number(e.target.dataset.group);
      if (e.target.checked) {
        userSelections.set(gIdx, null);
      } else {
        const group = searchResults.find((g) => g.index === gIdx);
        userSelections.set(gIdx, group?.candidates?.[0]?.id || null);
      }
      renderSearchResults();
    });
  });

  updateFloatingBar();
}

function getSelectedBooks() {
  const list = [];
  for (const group of searchResults) {
    const chosenId = userSelections.get(group.index);
    if (!chosenId) continue;
    const book = (group.candidates || []).find((b) => b.id === chosenId);
    if (book) list.push(book);
  }
  return list;
}

function updateFloatingBar() {
  const selected = getSelectedBooks();
  const bar = $('floatingAddBar');
  if (searchResults.length === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  $('selectedCount').textContent = selected.length;
  const btn = $('btnAddSelected');
  btn.textContent = `将已选的 ${selected.length} 本加入下载队列`;
  btn.disabled = selected.length === 0;
}

async function addSelectedToQueue() {
  const books = getSelectedBooks();
  if (!books.length) return;
  try {
    const res = await api('/api/queue/add', {
      method: 'POST',
      body: JSON.stringify({ books }),
    });
    showToast(`已将 ${res.added} 本加入下载队列`);
    switchTab('queue');
    fetchQueue();
  } catch (err) {
    showToast(err.message);
  }
}

// ---------- Download Queue ----------
const STATUS_LABELS = {
  pending: '待下载',
  downloading: '下载中...',
  completed: '已完成',
  failed: '失败',
  quota_paused: '额度暂停',
};

async function fetchQueue() {
  try {
    const { queue } = await api('/api/queue');
    renderQueue(queue);
  } catch (err) {
    console.error('fetchQueue error:', err);
  }
}

function renderQueue(q) {
  const s = q.summary || {};
  $('statTotal').textContent = s.total || 0;
  $('statCompleted').textContent = s.completed || 0;
  $('statPending').textContent = (s.pending || 0) + (s.downloading || 0);
  $('statPaused').textContent = s.quota_paused || 0;
  $('statFailed').textContent = s.failed || 0;
  $('queueTabBadge').textContent = s.total || 0;

  $('btnQueueStart').disabled = q.running;
  $('btnQueuePause').disabled = !q.running;

  const banner = $('workerBanner');
  if (q.message && (q.running || s.quota_paused > 0)) {
    banner.textContent = q.message;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  const tbody = $('queueTableBody');
  if (!q.items || q.items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">队列为空，请先在「导入书单」页搜索并添加电子书。</td></tr>`;
    return;
  }

  tbody.innerHTML = q.items
    .map((item) => {
      const detail =
        item.status === 'completed'
          ? escapeHtml(item.fileName || item.filePath)
          : item.error
          ? `<span class="q-detail err">${escapeHtml(item.error)}</span>`
          : '<span class="q-detail">-</span>';

      return `
        <tr>
          <td>
            <div class="q-title">${escapeHtml(item.title)}</div>
            <div class="q-author">${escapeHtml(item.author || '未知作者')} ${item.filesizeString ? '· ' + escapeHtml(item.filesizeString) : ''}</div>
          </td>
          <td><span class="${fmtBadgeClass(item.extension)}">${escapeHtml(item.extension || '?')}</span></td>
          <td><span class="badge badge-${item.status}">${STATUS_LABELS[item.status] || item.status}</span></td>
          <td><div class="q-detail">${detail}</div></td>
          <td style="text-align: right;">
            <button class="btn btn-danger-text btn-del-task" data-id="${escapeHtml(item.taskId)}" ${item.status === 'downloading' ? 'disabled' : ''}>删除</button>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('.btn-del-task').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/queue/${btn.dataset.id}`, { method: 'DELETE' });
        fetchQueue();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

// ---------- Tabs & Events ----------
function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

function initEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Settings toggle
  $('btnToggleSettings').addEventListener('click', () => {
    $('settingsPanel').classList.toggle('hidden');
  });
  $('btnCloseSettings').addEventListener('click', () => {
    $('settingsPanel').classList.add('hidden');
  });

  // Auth mode tabs
  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const mode = tab.dataset.authMode;
      document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.auth-cookie-field').forEach((el) => el.classList.toggle('hidden', mode !== 'cookie'));
      document.querySelectorAll('.auth-login-field').forEach((el) => el.classList.toggle('hidden', mode !== 'login'));
    });
  });

  // Quick login
  $('btnQuickLogin').addEventListener('click', async () => {
    const email = $('loginEmail').value.trim();
    const password = $('loginPassword').value;
    if (!email || !password) {
      setSettingsMsg('请填写邮箱和密码', 'err');
      return;
    }
    setSettingsMsg('正在登录换取凭证...');
    try {
      const res = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          domain: $('cfgDomain').value.trim(),
          proxyEnabled: $('cfgProxyEnabled').checked,
          proxyUrl: $('cfgProxyUrl').value.trim(),
        }),
      });
      $('cfgUserId').value = res.remix_userid;
      $('cfgUserKey').value = res.remix_userkey;
      $('loginPassword').value = '';
      setSettingsMsg('登录成功，已自动保存 remix_userid 与 remix_userkey！', 'ok');
      refreshProfile(true);
    } catch (err) {
      setSettingsMsg(err.message, 'err');
    }
  });

  // Save config
  $('btnSaveConfig').addEventListener('click', async () => {
    try {
      await saveConfigFromForm();
      setSettingsMsg('配置已保存到 data/config.json', 'ok');
      showToast('配置已保存');
    } catch (err) {
      setSettingsMsg(err.message, 'err');
    }
  });

  // Test connection
  $('btnTestConn').addEventListener('click', async () => {
    try {
      await saveConfigFromForm();
      setSettingsMsg('正在测试连接与额度...');
      await refreshProfile(false);
    } catch (err) {
      setSettingsMsg(err.message, 'err');
    }
  });

  $('btnRefreshProfile').addEventListener('click', () => refreshProfile(false));

  // Open folder
  $('btnOpenFolder').addEventListener('click', async () => {
    try {
      await api('/api/open-folder', { method: 'POST' });
    } catch (err) {
      showToast('打开文件夹失败：' + err.message);
    }
  });

  // Search
  $('btnStartSearch').addEventListener('click', startSearch);
  $('btnCancelSearch').addEventListener('click', cancelSearch);
  $('btnAddSelected').addEventListener('click', addSelectedToQueue);

  // Queue controls
  $('btnQueueStart').addEventListener('click', async () => {
    try {
      const { queue } = await api('/api/queue/start', { method: 'POST' });
      renderQueue(queue);
      showToast('开始执行下载队列');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnQueuePause').addEventListener('click', async () => {
    try {
      const { queue } = await api('/api/queue/pause', { method: 'POST' });
      renderQueue(queue);
      showToast('已请求暂停');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnQueueRetry').addEventListener('click', async () => {
    try {
      const res = await api('/api/queue/retry-failed', { method: 'POST' });
      renderQueue(res.state);
      showToast(res.count > 0 ? `已重置 ${res.count} 条失败任务` : '没有失败的任务');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnQueueClear').addEventListener('click', async () => {
    try {
      const res = await api('/api/queue/clear-completed', { method: 'POST' });
      renderQueue(res.state);
      showToast(res.removed > 0 ? `已清空 ${res.removed} 条已完成记录` : '没有已完成记录');
    } catch (err) {
      showToast(err.message);
    }
  });
}

// Init
initEvents();
loadConfig();
pollSearchStatus();
fetchQueue();
queuePollTimer = setInterval(fetchQueue, 2000);
