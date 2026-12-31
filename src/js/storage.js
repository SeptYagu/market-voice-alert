import { getBeijingClockParts } from './time.js';

export const STORAGE_KEYS = Object.freeze({
  WATCH_LIST: 'stock_watch_list',
  THEME: 'app_theme',
  SETTINGS: 'app_settings',
  VOICE: 'voice_settings',
  ALERTS: 'price_alerts',
  LIMIT_UP: 'limit_up_settings',
  MOMENTUM_PINS: 'momentum_pinned_codes',
  LIMIT_UP_PINS: 'limit_up_pinned_codes'
});

let _adapter = null;

export function setStorageAdapter(adapter) {
  _adapter = adapter || null;
  _klineMemoryCache.clear();
  _klineAccessTimes.clear();
}

function _storage() {
  if (_adapter) return _adapter;
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

export function getRaw(key) {
  const s = _storage();
  if (!s) return null;
  try {
    return s.getItem(key);
  } catch {
    return null;
  }
}

export function setRaw(key, value) {
  const s = _storage();
  if (!s) return false;
  try {
    s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function remove(key) {
  const s = _storage();
  if (!s) return;
  try {
    s.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function getJSON(key, defaultValue = null) {
  const raw = getRaw(key);
  if (raw === null || raw === undefined) return defaultValue;
  try {
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}

export function setJSON(key, value) {
  try {
    return setRaw(key, JSON.stringify(value));
  } catch {
    return false;
  }
}

export function getWatchList() {
  const list = getJSON(STORAGE_KEYS.WATCH_LIST, []);
  return Array.isArray(list) ? list : [];
}

export function setWatchList(list) {
  const arr = Array.isArray(list) ? list : [];
  return setJSON(STORAGE_KEYS.WATCH_LIST, arr);
}

export function addToWatchList(codeOrArray) {
  const list = getWatchList();
  const existing = new Set(list);
  const originalLength = list.length;
  for (const code of Array.isArray(codeOrArray) ? codeOrArray : [codeOrArray]) {
    const trimmed = typeof code === 'string' ? code.trim() : '';
    if (!trimmed || existing.has(trimmed)) continue;
    existing.add(trimmed);
    list.push(trimmed);
  }
  if (list.length === originalLength) return list;
  const ok = setWatchList(list);
  if (!ok) {
    throw new Error('存储空间不足或写入失败');
  }
  return list;
}

export function removeFromWatchList(codeOrArray) {
  const toRemove = new Set(
    Array.isArray(codeOrArray) ? codeOrArray : [codeOrArray]
  );
  const next = getWatchList().filter((c) => !toRemove.has(c));
  setWatchList(next);
  return next;
}

export function getTheme() {
  return getRaw(STORAGE_KEYS.THEME);
}

export function setTheme(theme) {
  if (!theme) return;
  setRaw(STORAGE_KEYS.THEME, String(theme));
}

export function getSettings() {
  const s = getJSON(STORAGE_KEYS.SETTINGS, {});
  return s && typeof s === 'object' ? s : {};
}

export function setSettings(obj) {
  setJSON(STORAGE_KEYS.SETTINGS, obj && typeof obj === 'object' ? obj : {});
}

export function patchSettings(patch) {
  if (!patch || typeof patch !== 'object') return getSettings();
  const next = { ...getSettings(), ...patch };
  setSettings(next);
  return next;
}

export function getVoiceSettings() {
  const v = getJSON(STORAGE_KEYS.VOICE, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function setVoiceSettings(obj) {
  setJSON(STORAGE_KEYS.VOICE, obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {});
}

export function patchVoiceSettings(patch) {
  if (!patch || typeof patch !== 'object') return getVoiceSettings();
  const next = { ...getVoiceSettings(), ...patch };
  setVoiceSettings(next);
  return next;
}

export function getAlertSettings() {
  const v = getJSON(STORAGE_KEYS.ALERTS, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function setAlertSettings(obj) {
  setJSON(STORAGE_KEYS.ALERTS, obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {});
}

export function patchAlertSettings(patch) {
  if (!patch || typeof patch !== 'object') return getAlertSettings();
  const next = { ...getAlertSettings(), ...patch };
  setAlertSettings(next);
  return next;
}

export const STORAGE_KEY_SUBSCRIBED = 'subscribed_codes';

export function getSubscribedCodes() {
  const list = getJSON(STORAGE_KEY_SUBSCRIBED, []);
  return Array.isArray(list) ? list.filter((c) => typeof c === 'string') : [];
}

export function setSubscribedCodes(list) {
  const arr = Array.isArray(list) ? list.filter((c) => typeof c === 'string') : [];
  return setJSON(STORAGE_KEY_SUBSCRIBED, arr);
}

function _getCodeList(key) {
  const list = getJSON(key, []);
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const code of list) {
    if (typeof code !== 'string') continue;
    const s = code.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function _setCodeList(key, list) {
  const seen = new Set();
  const out = [];
  for (const code of Array.isArray(list) ? list : []) {
    if (typeof code !== 'string') continue;
    const s = code.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  setJSON(key, out);
  return out;
}

export function getMomentumPinnedCodes() {
  return _getCodeList(STORAGE_KEYS.MOMENTUM_PINS);
}

export function setMomentumPinnedCodes(list) {
  return _setCodeList(STORAGE_KEYS.MOMENTUM_PINS, list);
}

export function getLimitUpPinnedCodes() {
  return _getCodeList(STORAGE_KEYS.LIMIT_UP_PINS);
}

export function setLimitUpPinnedCodes(list) {
  return _setCodeList(STORAGE_KEYS.LIMIT_UP_PINS, list);
}

export const DEFAULT_LIMIT_UP_SETTINGS = Object.freeze({
  refreshInterval: 30000
});

export function normalizeLimitUpSettings(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const raw = Number(src.refreshInterval);
  const allowed = [10000, 30000, 60000];
  const refreshInterval = allowed.includes(raw) ? raw : DEFAULT_LIMIT_UP_SETTINGS.refreshInterval;
  return { refreshInterval };
}

export function getLimitUpSettings() {
  return normalizeLimitUpSettings(getJSON(STORAGE_KEYS.LIMIT_UP, {}));
}

export function setLimitUpSettings(obj) {
  const norm = normalizeLimitUpSettings(obj);
  setJSON(STORAGE_KEYS.LIMIT_UP, norm);
  return norm;
}

export function patchLimitUpSettings(patch) {
  if (!patch || typeof patch !== 'object') return getLimitUpSettings();
  const next = normalizeLimitUpSettings({ ...getLimitUpSettings(), ...patch });
  setJSON(STORAGE_KEYS.LIMIT_UP, next);
  return next;
}

// =====================================================================
// klineCache — K 线数据持久化 (Phase 8)
// Persists K-line responses (32-320 items each) in localStorage so repeat
// openings + period switches skip the 4-5s Eastmoney fetch. Mirrors the
// luCache pattern from Phase 7 but with period-aware keying and 盘中 TTL.
// =====================================================================

export const KLINE_CACHE_KEY = 'kline-cache-v1';
export const KLINE_TTL_MS = 60 * 60 * 1000;     // 盘中 1h
export const KLINE_MINUTE_TTL_MS = 2 * 60 * 1000;
export const KLINE_MAX_ENTRIES = 100;            // 容量上限 (10 stocks × 10 periods)
const MINUTE_PERIODS = new Set(['1m', '5m', '15m', '30m', '60m']);

function _isMarketOpen(now = Date.now()) {
  const d = new Date(now);
  const parts = getBeijingClockParts(d);
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  if (day === 0 || day === 6) return false;
  const t = parts.hour * 60 + parts.minute;
  return (t >= 9 * 60 + 30 && t < 11 * 60 + 30) || (t >= 13 * 60 && t < 15 * 60);
}

export function isKlineCacheStale(code, period, now = Date.now()) {
  const entry = _readKlineCacheEntry(code, period);
  if (!entry || typeof entry.fetchedAt !== 'number') return false;

  const fetchedAt = entry.fetchedAt;
  const ageMs = now - fetchedAt;
  if (ageMs < 0) return false;

  const isMinute = MINUTE_PERIODS.has(period);
  const marketOpen = _isMarketOpen(now);

  // 1. 盘中交易时段：严格依据 TTL 判定
  if (marketOpen) {
    const ttlMs = isMinute ? KLINE_MINUTE_TTL_MS : KLINE_TTL_MS;
    return ageMs > ttlMs;
  }

  const nowParts = getBeijingClockParts(new Date(now));
  const fetchParts = getBeijingClockParts(new Date(fetchedAt));
  const isSameDay = nowParts.year === fetchParts.year &&
                    nowParts.month === fetchParts.month &&
                    nowParts.day === fetchParts.day;
  const fetchMinute = fetchParts.hour * 60 + fetchParts.minute;
  const nowMinute = nowParts.hour * 60 + nowParts.minute;

  // 2. 分钟级 K 线在非交易时段
  if (isMinute) {
    // 跨日、超过30分钟、或拉取于收盘前而当前已收盘（缺失尾盘数据）均视为过期
    if (!isSameDay || ageMs > 30 * 60 * 1000) return true;
    if (fetchMinute < 15 * 60 && nowMinute >= 15 * 60) return true;
    return false;
  }

  // 3. 日/周/月 K 线在非交易时段
  // 超过 7 天无条件过期
  if (ageMs > 7 * 24 * 60 * 60 * 1000) return true;

  if (isSameDay) {
    // 同一天：若抓取时处于 15:00 盘中前，而当前已收盘（>=15:00），盘中未收盘日K已过时，需要抓取最终收盘K线
    if (fetchMinute < 15 * 60 && nowMinute >= 15 * 60) {
      return true;
    }
    // 同在上午/午盘前抓取（如午间休市）：遵循 1 小时 TTL
    if (fetchMinute < 15 * 60 && nowMinute < 15 * 60) {
      return ageMs > KLINE_TTL_MS;
    }
    // 15:00 盘后抓取的数据包含当日终盘数据，当晚一直有效
    return false;
  }

  // 跨日情况：
  // 若前一日抓取于 15:00 之前（属于盘中未完成日K），必须重新抓取
  if (fetchMinute < 15 * 60) return true;

  const nowDay = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day)).getUTCDay();
  const fetchDay = new Date(Date.UTC(fetchParts.year, fetchParts.month - 1, fetchParts.day)).getUTCDay();

  // 周五盘后（>=15:00）拉取的数据在周六、周日以及周一早盘 09:30 开盘前均保持有效
  if (fetchDay === 5 && (nowDay === 6 || nowDay === 0 || (nowDay === 1 && nowMinute < 9 * 60 + 30)) && ageMs <= 4 * 24 * 60 * 60 * 1000) {
    return false;
  }

  // 工作日盘后（>=15:00）抓取的数据在次日早盘 09:30 开盘前保持有效
  if (nowDay >= 1 && nowDay <= 5 && nowMinute < 9 * 60 + 30 && ageMs < 24 * 60 * 60 * 1000) {
    return false;
  }

  // 工作日一旦已开盘（>=09:30），前日K线视为过期（需要合成或拉取新一日实时日K）
  return true;
}

const _klineMemoryCache = new Map();

function _readKlineCacheEntry(code, period) {
  const key = `${code}|${period}`;
  try {
    const raw = getRaw(KLINE_CACHE_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && obj.entries && obj.entries[key]) {
        const entry = obj.entries[key];
        if (entry && entry.code === code && entry.period === period) {
          return entry;
        }
      }
    }
  } catch {
    /* fallback */
  }
  const mem = _klineMemoryCache.get(key) || null;
  if (mem && mem.code === code && mem.period === period) {
    return mem;
  }
  return null;
}

function _writeKlineCacheObject(obj) {
  const ok = setRaw(KLINE_CACHE_KEY, JSON.stringify(obj));
  if (!ok) {
    const err = new Error('QuotaExceeded');
    err.name = 'QuotaExceededError';
    throw err;
  }
}

function _readKlineCacheObject() {
  try {
    const raw = getRaw(KLINE_CACHE_KEY);
    if (!raw) return { version: 1, entries: {} };
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || !obj.entries) return { version: 1, entries: {} };
    return obj;
  } catch {
    return { version: 1, entries: {} };
  }
}

const _klineAccessTimes = new Map();

export function klineCacheGetAccessTime(code, period) {
  if (!code || !period) return 0;
  const key = `${code}|${period}`;
  if (_klineAccessTimes.has(key)) return _klineAccessTimes.get(key);
  const entry = _readKlineCacheEntry(code, period);
  return entry ? (entry.lastAccessedAt || entry.fetchedAt || 0) : 0;
}

function _getEntryLastAccessed(entry, key) {
  if (_klineAccessTimes.has(key)) return _klineAccessTimes.get(key);
  return (entry && (entry.lastAccessedAt || entry.fetchedAt)) || 0;
}

export function klineCacheGet(code, period) {
  if (!code || !period) return null;
  const entry = _readKlineCacheEntry(code, period);
  if (!entry) return null;
  if (entry && isKlineCacheStale(code, period)) return null;
  // Update in-memory LRU timestamp without synchronously serializing and writing to localStorage
  _klineAccessTimes.set(`${code}|${period}`, Date.now());
  return entry.data;
}

export function klineCacheHas(code, period) {
  if (!code || !period) return false;
  return _readKlineCacheEntry(code, period) !== null;
}

function _persistKlineCacheWithFallback(obj, currentKey, currentEntry) {
  try {
    _writeKlineCacheObject(obj);
    return;
  } catch {
    // QuotaExceeded → 阶段 1: 淘汰 50% 最旧条目并重试
  }

  try {
    const retry = Object.entries(obj.entries);
    retry.sort((a, b) => _getEntryLastAccessed(a[1], a[0]) - _getEntryLastAccessed(b[1], b[0]));
    const removeCount = Math.floor(retry.length / 2);
    for (let i = 0; i < removeCount; i++) {
      const k = retry[i][0];
      delete obj.entries[k];
      _klineAccessTimes.delete(k);
      _klineMemoryCache.delete(k);
    }
    _writeKlineCacheObject(obj);
    return;
  } catch {
    // QuotaExceeded → 阶段 2: 循环淘汰直到仅保留最后 3 个条目
  }

  try {
    const remaining = Object.entries(obj.entries);
    remaining.sort((a, b) => _getEntryLastAccessed(a[1], a[0]) - _getEntryLastAccessed(b[1], b[0]));
    if (remaining.length > 3) {
      const toRemove = remaining.slice(0, remaining.length - 3);
      for (const [k] of toRemove) {
        delete obj.entries[k];
        _klineAccessTimes.delete(k);
        _klineMemoryCache.delete(k);
      }
      _writeKlineCacheObject(obj);
      return;
    }
  } catch {
    // QuotaExceeded → 阶段 3: 若依然超限，清理持久化旧键并尝试单条写入
  }

  try {
    remove(KLINE_CACHE_KEY);
    for (const k of Object.keys(obj.entries)) {
      if (k !== currentKey) {
        _klineAccessTimes.delete(k);
        _klineMemoryCache.delete(k);
      }
    }
    _writeKlineCacheObject({
      version: 1,
      entries: { [currentKey]: currentEntry }
    });
    return;
  } catch {
    // 彻底超限，清理持久化旧键并降级为纯内存 Map
    try { remove(KLINE_CACHE_KEY); } catch { /* ignore */ }
    for (const k of Object.keys(obj.entries)) {
      if (k !== currentKey) {
        _klineAccessTimes.delete(k);
        _klineMemoryCache.delete(k);
      }
    }
    _klineMemoryCache.set(currentKey, currentEntry);
    console.warn('[storage] Kline cache quota exceeded; persistent storage cleared, falling back to in-memory store.');
  }
}

export function klineCacheSet(code, period, data) {
  if (!code || !period) return;
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return;
  // A stale server answer (every upstream failed) is shown once but never
  // persisted: cached, it would look fresh for an hour and hide missing days.
  if (data.stale === true) return;
  if (!_storage()) return;
  const key = `${code}|${period}`;
  const now = Date.now();
  // Age counts from when the server built the data, not when the browser
  // received it: a server cache entry 50 minutes old has 10 minutes left.
  const generatedAt = Number(data.generatedAt);
  const fetchedAt = Number.isFinite(generatedAt) && generatedAt > 0 && generatedAt <= now ? generatedAt : now;
  _klineAccessTimes.set(key, now);
  let obj;
  try {
    obj = _readKlineCacheObject();
  } catch {
    obj = { version: 1, entries: {} };
  }
  const entry = {
    code,
    period,
    data,
    fetchedAt,
    lastAccessedAt: now,
    lastBarTime: data.items.length ? data.items[data.items.length - 1].time : 0
  };
  obj.entries[key] = entry;

  // LRU 容量：合并持久化与内存副本统一计算上限与淘汰，杜绝孤岛副本残留
  const allKeys = new Set([...Object.keys(obj.entries), ..._klineMemoryCache.keys()]);
  if (allKeys.size > KLINE_MAX_ENTRIES) {
    const sortedKeys = Array.from(allKeys).sort((k1, k2) => {
      // 1. 当前正在写入的 key 绝不能在容量淘汰中被误淘汰
      if (k1 === key) return 1;
      if (k2 === key) return -1;

      const e1 = obj.entries[k1] || _klineMemoryCache.get(k1);
      const e2 = obj.entries[k2] || _klineMemoryCache.get(k2);
      const t1 = _getEntryLastAccessed(e1, k1);
      const t2 = _getEntryLastAccessed(e2, k2);
      if (t1 !== t2) {
        return t1 - t2;
      }

      // 2. 时间戳相等时：仅存在于内存的孤岛条目优先淘汰
      const m1 = !obj.entries[k1] && _klineMemoryCache.has(k1);
      const m2 = !obj.entries[k2] && _klineMemoryCache.has(k2);
      if (m1 !== m2) {
        return m1 ? -1 : 1;
      }

      // 3. 确定性稳定 tie-break：按 key 码元字典序排序
      return k1 < k2 ? -1 : (k1 > k2 ? 1 : 0);
    });
    const toRemove = sortedKeys.slice(0, allKeys.size - KLINE_MAX_ENTRIES);
    for (const k of toRemove) {
      delete obj.entries[k];
      _klineAccessTimes.delete(k);
      _klineMemoryCache.delete(k);
    }
  }

  // 兜底不变式加固：若内存中条目依然超限，直接淘汰最旧内存条目
  if (_klineMemoryCache.size > KLINE_MAX_ENTRIES) {
    const memKeys = Array.from(_klineMemoryCache.keys()).sort((k1, k2) => {
      if (k1 === key) return 1;
      if (k2 === key) return -1;
      const t1 = _getEntryLastAccessed(_klineMemoryCache.get(k1), k1);
      const t2 = _getEntryLastAccessed(_klineMemoryCache.get(k2), k2);
      return t1 !== t2 ? t1 - t2 : (k1 < k2 ? -1 : (k1 > k2 ? 1 : 0));
    });
    const extra = memKeys.slice(0, _klineMemoryCache.size - KLINE_MAX_ENTRIES);
    for (const k of extra) {
      _klineMemoryCache.delete(k);
      _klineAccessTimes.delete(k);
    }
  }

  _persistKlineCacheWithFallback(obj, key, entry);
}

export function klineCachePrune() {
  const now = Date.now();
  for (const [k, e] of _klineMemoryCache.entries()) {
    if (e && typeof e.fetchedAt === 'number' && isKlineCacheStale(e.code, e.period, now)) {
      _klineMemoryCache.delete(k);
      _klineAccessTimes.delete(k);
    }
  }
  try {
    const obj = _readKlineCacheObject();
    let removed = 0;
    for (const [k, e] of Object.entries(obj.entries)) {
      if (e && typeof e.fetchedAt === 'number' && isKlineCacheStale(e.code, e.period, now)) {
        delete obj.entries[k];
        _klineAccessTimes.delete(k);
        _klineMemoryCache.delete(k);
        removed++;
      }
    }
    if (removed > 0) _writeKlineCacheObject(obj);
  } catch { /* ignore */ }
}

export function klineCacheClear() {
  _klineAccessTimes.clear();
  _klineMemoryCache.clear();
  try { remove(KLINE_CACHE_KEY); } catch { /* ignore */ }
}
