const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir, loadConfig } = require('./config');
const zlib = require('./zlib');

const QUEUE_PATH = path.join(DATA_DIR, 'queue.json');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(minMs, maxMs) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

// ---------- Batch Search State ----------
const searchState = {
  running: false,
  cancelled: false,
  total: 0,
  current: 0,
  currentQuery: '',
  results: [],
  error: null,
};

function parseBookLines(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  return rawText
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^\s*(?:\[\d+\]|\(\d+\)|（\d+）|\d+\s*[.、)）:：-]|[-•*·])\s*/, '')
        .trim()
    )
    .filter(Boolean);
}

function sortByFormatPriority(books, formatPriority) {
  const priority = Array.isArray(formatPriority) ? formatPriority : ['epub', 'azw3', 'mobi', 'pdf'];
  return [...books].sort((a, b) => {
    const ia = priority.indexOf((a.extension || '').toLowerCase());
    const ib = priority.indexOf((b.extension || '').toLowerCase());
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    return ra - rb;
  });
}

function getSearchStatus() {
  return {
    running: searchState.running,
    cancelled: searchState.cancelled,
    total: searchState.total,
    current: searchState.current,
    currentQuery: searchState.currentQuery,
    results: searchState.results,
    error: searchState.error,
  };
}

function cancelBatchSearch() {
  if (searchState.running) {
    searchState.cancelled = true;
  }
}

async function startBatchSearch(rawText) {
  if (searchState.running) {
    throw new Error('当前已有批量搜索任务正在运行，请等待完成或先取消');
  }

  const queries = parseBookLines(rawText);
  if (queries.length === 0) {
    throw new Error('书单内容为空，请每行输入一本书名');
  }

  const cfg = loadConfig();
  if (!cfg.domain) {
    throw new Error('请先在设置中配置 Z-Library 专属域名');
  }

  searchState.running = true;
  searchState.cancelled = false;
  searchState.total = queries.length;
  searchState.current = 0;
  searchState.currentQuery = '';
  searchState.results = [];
  searchState.error = null;

  // Run asynchronously in background
  (async () => {
    try {
      for (let i = 0; i < queries.length; i += 1) {
        if (searchState.cancelled) break;
        const query = queries[i];
        searchState.current = i + 1;
        searchState.currentQuery = query;

        try {
          const found = await zlib.searchBook(query, cfg);
          const sorted = sortByFormatPriority(found, cfg.formatPriority).slice(0, 5);
          searchState.results.push({
            index: i,
            query,
            status: sorted.length > 0 ? 'found' : 'empty',
            error: null,
            candidates: sorted,
            selectedBookId: sorted.length > 0 ? sorted[0].id : null,
          });
        } catch (err) {
          searchState.results.push({
            index: i,
            query,
            status: 'error',
            error: err.message || '搜索失败',
            candidates: [],
            selectedBookId: null,
          });
        }

        if (i < queries.length - 1 && !searchState.cancelled) {
          await sleep(randomBetween(1500, 2500));
        }
      }
    } catch (err) {
      searchState.error = err.message || '批量搜索异常中断';
    } finally {
      searchState.running = false;
      searchState.currentQuery = '';
    }
  })();

  return getSearchStatus();
}

// ---------- Download Queue State ----------
let queueItems = [];
let workerRunning = false;
let pauseRequested = false;
let lastWorkerMessage = '';

function loadQueue() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(QUEUE_PATH)) {
    queueItems = [];
    return queueItems;
  }
  try {
    const raw = fs.readFileSync(QUEUE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    queueItems = Array.isArray(parsed) ? parsed : [];
    // Reset any interrupted "downloading" task back to "pending"
    let dirty = false;
    for (const item of queueItems) {
      if (item.status === 'downloading') {
        item.status = 'pending';
        dirty = true;
      }
    }
    if (dirty) saveQueue();
  } catch (err) {
    console.error('[queue] 读取 queue.json 失败:', err.message);
    queueItems = [];
  }
  return queueItems;
}

function saveQueue() {
  ensureDir(DATA_DIR);
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(queueItems, null, 2), 'utf8');
}

function getQueueState() {
  const summary = {
    total: queueItems.length,
    completed: 0,
    pending: 0,
    downloading: 0,
    failed: 0,
    quota_paused: 0,
  };
  for (const item of queueItems) {
    if (summary[item.status] !== undefined) {
      summary[item.status] += 1;
    }
  }
  return {
    running: workerRunning,
    pauseRequested,
    message: lastWorkerMessage,
    summary,
    items: queueItems,
  };
}

function addToQueue(books) {
  if (!Array.isArray(books) || books.length === 0) {
    throw new Error('请至少选择一本书加入队列');
  }

  let added = 0;
  for (const book of books) {
    if (!book || !book.id || !book.hash) continue;
    const task = {
      taskId: crypto.randomUUID(),
      bookId: String(book.id),
      hash: String(book.hash),
      title: String(book.title || '未命名书籍'),
      author: String(book.author || ''),
      year: String(book.year || ''),
      publisher: String(book.publisher || ''),
      extension: String(book.extension || '').toLowerCase(),
      filesizeString: String(book.filesizeString || ''),
      language: String(book.language || ''),
      status: 'pending',
      fileName: '',
      filePath: '',
      error: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    queueItems.push(task);
    added += 1;
  }

  saveQueue();
  return { added, state: getQueueState() };
}

function markRemainingAsQuotaPaused(startIndex, reason) {
  for (let i = startIndex; i < queueItems.length; i += 1) {
    const it = queueItems[i];
    if (it.status === 'pending' || it.status === 'downloading') {
      it.status = 'quota_paused';
      it.error = reason;
      it.updatedAt = new Date().toISOString();
    }
  }
  saveQueue();
}

async function startDownload() {
  if (workerRunning) {
    return getQueueState();
  }

  // Resume quota_paused items seamlessly
  let resumed = false;
  for (const item of queueItems) {
    if (item.status === 'quota_paused') {
      item.status = 'pending';
      item.error = '';
      item.updatedAt = new Date().toISOString();
      resumed = true;
    }
  }
  if (resumed) saveQueue();

  const hasPending = queueItems.some((item) => item.status === 'pending');
  if (!hasPending) {
    lastWorkerMessage = '队列中没有待下载的任务';
    return getQueueState();
  }

  workerRunning = true;
  pauseRequested = false;
  lastWorkerMessage = '正在执行下载队列...';

  (async () => {
    try {
      // Optional pre-check of quota
      try {
        const profile = await zlib.getProfile();
        if (profile.downloadsRemaining <= 0) {
          const reason = `今日下载额度已用完（${profile.downloadsToday} / ${profile.downloadsLimit}），已自动暂停`;
          markRemainingAsQuotaPaused(0, reason);
          lastWorkerMessage = reason;
          workerRunning = false;
          return;
        }
      } catch (err) {
        console.warn('[queue] 下载前额度检查跳过:', err.message);
      }

      for (let i = 0; i < queueItems.length; i += 1) {
        if (pauseRequested) {
          lastWorkerMessage = '已暂停下载';
          break;
        }

        const item = queueItems[i];
        if (item.status !== 'pending') continue;

        item.status = 'downloading';
        item.error = '';
        item.updatedAt = new Date().toISOString();
        saveQueue();

        try {
          const result = await zlib.downloadBook({
            id: item.bookId,
            hash: item.hash,
            title: item.title,
            author: item.author,
            extension: item.extension,
          });
          item.status = 'completed';
          item.fileName = result.fileName;
          item.filePath = result.filePath;
          item.error = '';
          item.updatedAt = new Date().toISOString();
          saveQueue();
        } catch (err) {
          if (err.code === 'QUOTA_EXCEEDED') {
            const reason = err.message || '今日下载额度已耗尽，已自动暂停，明日可点击继续下载';
            markRemainingAsQuotaPaused(i, reason);
            lastWorkerMessage = reason;
            break;
          }
          item.status = 'failed';
          item.error = err.message || '下载失败';
          item.updatedAt = new Date().toISOString();
          saveQueue();
        }

        // Wait 3-5 seconds before next pending item
        const hasMorePending = queueItems.slice(i + 1).some((x) => x.status === 'pending');
        if (hasMorePending && !pauseRequested) {
          const waitMs = randomBetween(3000, 5000);
          const step = 250;
          for (let elapsed = 0; elapsed < waitMs; elapsed += step) {
            if (pauseRequested) break;
            await sleep(step);
          }
        }
      }

      if (!pauseRequested && !queueItems.some((x) => x.status === 'quota_paused')) {
        lastWorkerMessage = '队列处理完毕';
      }
    } finally {
      workerRunning = false;
      pauseRequested = false;
    }
  })();

  return getQueueState();
}

function pauseDownload() {
  if (workerRunning) {
    pauseRequested = true;
    lastWorkerMessage = '正在暂停（等待当前任务完成）...';
  }
  return getQueueState();
}

function retryFailed() {
  let count = 0;
  for (const item of queueItems) {
    if (item.status === 'failed') {
      item.status = 'pending';
      item.error = '';
      item.updatedAt = new Date().toISOString();
      count += 1;
    }
  }
  if (count > 0) saveQueue();
  return { count, state: getQueueState() };
}

function clearCompleted() {
  const before = queueItems.length;
  queueItems = queueItems.filter((item) => item.status !== 'completed');
  const removed = before - queueItems.length;
  if (removed > 0) saveQueue();
  return { removed, state: getQueueState() };
}

function deleteItem(taskId) {
  const idx = queueItems.findIndex((item) => item.taskId === taskId);
  if (idx === -1) {
    throw new Error('未找到指定的队列任务');
  }
  if (queueItems[idx].status === 'downloading') {
    throw new Error('该任务正在下载中，无法删除');
  }
  queueItems.splice(idx, 1);
  saveQueue();
  return getQueueState();
}

// Initialize queue from disk on module load
loadQueue();

module.exports = {
  getSearchStatus,
  startBatchSearch,
  cancelBatchSearch,
  getQueueState,
  addToQueue,
  startDownload,
  pauseDownload,
  retryFailed,
  clearCompleted,
  deleteItem,
};
