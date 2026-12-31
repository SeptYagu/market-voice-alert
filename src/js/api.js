import {
  parseTencent,
  parseEastmoney,
  parseSinaFuture,
  toEastmoneySecId,
  inferAssetType,
  ASSET_TYPES,
  normalizeCode
} from './parser.js';
import { resolveSessionStrategy } from './marketSession.js';
import {
  isGlobalFutureCode,
  toSinaGlobalSymbol
} from './futures/globalCatalog.js';
import { isValidPeriod } from './kline.js';
import { klineCacheGet, klineCacheSet } from './storage.js';
import { chartSecondsToTime } from './time.js';
import { isFutureCode } from './futures/instrument.js';
import { fetchFuturesQuotes, fetchFuturesIntraday, fetchFuturesKline } from './futures/futuresApi.js';

// `source`: indicates original market data provider (e.g. 'tencent', 'sina', 'aktools').
// `cacheSource`: indicates cache tier / resolution layer (e.g. 'shared-cache', 'memory', 'upstream').


const STOCK_RE = /^(sh|sz|bj)\d{6}$/i;
export const FUTURE_RE = /^(?:nf_?)?[a-z]{1,3}\d{1,4}$/i;

export const EASTMONEY_FIELDS = 'f43,f44,f45,f46,f47,f48,f50,f51,f52,f57,f58,f60,f107,f116,f117,f169,f170';
const INTRADAY_SESSION_RANGES = Object.freeze([
  Object.freeze([9 * 60 + 15, 11 * 60 + 30]),
  Object.freeze([13 * 60, 15 * 60])
]);

const TENCENT_CODE_RE = /^(?:(?:sh|sz|bj)\d{6}|(?:hk|r_hk)\d{5}|us[a-z0-9._-]+)$/i;
// Stock codes /api/cache/kline accepts (server normalizeCodeParam).
const SERVER_KLINE_CODE_RE = /^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|us[a-z0-9._-]+)$/i;

export function buildTencentUrl(codes) {
  const list = (Array.isArray(codes) ? codes : [codes])
    .filter((c) => typeof c === 'string' && TENCENT_CODE_RE.test(c.trim()))
    .map((c) => {
      const raw = c.trim();
      const hkMatch = raw.match(/^(?:hk|r_hk)(\d{5})$/i);
      if (hkMatch) {
        return `r_hk${hkMatch[1]}`;
      }
      if (/^us/i.test(raw)) {
        return raw;
      }
      return raw.toLowerCase();
    });
  if (!list.length) return null;
  return `/api/tencent/q=${list.join(',')}`;
}

export function buildEastmoneyUrl(code) {
  const secid = toEastmoneySecId(code);
  if (!secid) return null;
  return `/api/eastmoney/qt/stock/get?secid=${secid}&fields=${EASTMONEY_FIELDS}`;
}

export function toSinaFutureSymbol(code) {
  if (!code || typeof code !== 'string') return '';
  const s = code.trim();
  if (/^hf_/i.test(s)) return s;
  if (/^gl_/i.test(s) || isGlobalFutureCode(s)) return toSinaGlobalSymbol(s) || s;
  if (/^nf_/i.test(s)) return s;
  if (/^nf[a-z0-9]+$/i.test(s)) return s.toLowerCase();
  return `nf_${s.toUpperCase()}`;
}

export function buildSinaFutureUrl(codes) {
  const list = (Array.isArray(codes) ? codes : [codes])
    .filter((c) => typeof c === 'string' && (FUTURE_RE.test(c) || isFutureCode(c) || isGlobalFutureCode(c) || /^hf_/i.test(c) || /^gl_/i.test(c)))
    .map(toSinaFutureSymbol)
    .filter(Boolean);
  if (!list.length) return null;
  return `/api/sina/list=${list.join(',')}`;
}

export function splitCodes(codes) {
  const list = (Array.isArray(codes) ? codes : [codes]).filter(
    (c) => typeof c === 'string' && c.length > 0
  );
  const stocks = [];
  const futures = [];
  const globalFutures = [];

  for (const c of list) {
    const trimmed = c.trim();
    if (!trimmed) continue;
    const norm = normalizeCode(trimmed);
    const target = norm || trimmed;
    const type = inferAssetType(target);

    if (type === ASSET_TYPES.FUTURES_GLOBAL || isGlobalFutureCode(target) || /^gl_/i.test(target) || /^hf_/i.test(target)) {
      globalFutures.push(target);
    } else if (type === ASSET_TYPES.FUTURES_CN || FUTURE_RE.test(target) || isFutureCode(target)) {
      futures.push(target);
    } else if (type === ASSET_TYPES.STOCK_HK || /^(?:hk|r_hk)\d{5}$/i.test(target)) {
      stocks.push(target);
    } else if (type === ASSET_TYPES.STOCK_US || /^us[a-z0-9._-]+$/i.test(target)) {
      stocks.push(target);
    } else if (STOCK_RE.test(target) || /^\d{6}$/.test(target)) {
      stocks.push(target);
    }
    // Unknown or invalid codes are safely ignored
  }

  return { stocks, futures, globalFutures };
}

async function fetchGbkText(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

export async function fetchTencent(codes, { signal, openingCodes = [] } = {}) {
  const url = buildTencentUrl(codes);
  if (!url) return [];
  const text = await fetchGbkText(url, signal);
  return parseTencent(text,{openingCodes:new Set(openingCodes)});
}

export async function fetchEastmoneyOne(code, { signal } = {}) {
  const url = buildEastmoneyUrl(code);
  if (!url) return null;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  // This endpoint answers one security. A missing or contradictory exchange
  // echo is not evidence for another row, even when its six digits match.
  const domestic = STOCK_RE.test(code);
  if (domestic && ![0, 1, '0', '1'].includes(json?.data?.f107)) return null;
  const quote = parseEastmoney(json);
  return domestic && quote?.code !== code ? null : quote;
}

export async function fetchEastmoney(codes, opts = {}) {
  const list = Array.isArray(codes) ? codes : [codes];
  const results = await Promise.allSettled(
    list.map((c) => fetchEastmoneyOne(c, opts))
  );
  const out = [];
  const errors = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      out.push(r.value);
    } else if (r.status === 'rejected') {
      if (r.reason && r.reason.name === 'AbortError') throw r.reason;
      errors.push(r.reason);
    }
  }
  if (!out.length && errors.length) {
    throw errors[0];
  }
  return out;
}

export async function fetchSinaFuture(codes, { signal } = {}) {
  const url = buildSinaFutureUrl(codes);
  if (!url) return [];
  const text = await fetchGbkText(url, signal);
  return parseSinaFuture(text);
}

export async function fetchQuotes(codes, opts = {}) {
  const { stocks, futures, globalFutures = [] } = splitCodes(codes);
  const tasks = [];
  const errors = [];

  if (stocks.length) {
    tasks.push(
      (async () => {
        let tencentQuotes = [];
        let tencentError = null;
        try {
          tencentQuotes = await fetchTencent(stocks, opts);
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          tencentError = err;
        }
        const gotCodes = new Set((tencentQuotes || []).map((q) => q && q.code).filter(Boolean));
        const missingStocks = stocks.filter((c) => !gotCodes.has(c));
        if (!missingStocks.length) {
          return tencentQuotes || [];
        }
        try {
          const emQuotes = await fetchEastmoney(missingStocks, opts);
          const combined = [...(tencentQuotes || []), ...(emQuotes || [])];
          if (!combined.length && tencentError) {
            throw tencentError;
          }
          return combined;
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (tencentQuotes && tencentQuotes.length) return tencentQuotes;
          throw (tencentError || err);
        }
      })()
    );
  }

  if (futures.length) {
    tasks.push(
      (async () => {
        let futQuotes = [];
        let futError = null;
        try {
          futQuotes = await fetchFuturesQuotes(futures, opts);
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          futError = err;
        }
        const gotCodes = new Set((futQuotes || []).map((q) => q && q.code).filter(Boolean));
        const missingFutures = futures.filter((c) => !gotCodes.has(c));
        if (!missingFutures.length) {
          return futQuotes || [];
        }
        try {
          const sinaQuotes = await fetchSinaFuture(missingFutures, opts);
          const combined = [...(futQuotes || []), ...(sinaQuotes || [])];
          if (!combined.length && futError) {
            throw futError;
          }
          return combined;
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (futQuotes && futQuotes.length) return futQuotes;
          throw (futError || err);
        }
      })()
    );
  }

  if (globalFutures.length) {
    tasks.push(
      (async () => {
        let gfQuotes = [];
        let gfError = null;
        try {
          gfQuotes = await fetchEastmoney(globalFutures, opts);
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          gfError = err;
        }
        const gotCodes = new Set((gfQuotes || []).map((q) => q && q.code).filter(Boolean));
        const missingGf = globalFutures.filter((c) => !gotCodes.has(c));
        if (!missingGf.length) {
          return gfQuotes || [];
        }
        try {
          const sinaQuotes = await fetchSinaFuture(missingGf, opts);
          const combined = [...(gfQuotes || []), ...(sinaQuotes || [])];
          if (!combined.length && gfError) {
            throw gfError;
          }
          return combined;
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (gfQuotes && gfQuotes.length) return gfQuotes;
          throw (gfError || err);
        }
      })()
    );
  }

  const results = await Promise.allSettled(tasks);
  for (const r of results) {
    if (r.status === 'rejected') {
      if (r.reason && r.reason.name === 'AbortError') throw r.reason;
      errors.push(r.reason);
    }
  }

  const fulfilled = results
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value || []);

  if ((stocks.length || futures.length || globalFutures.length) && !fulfilled.length && errors.length) {
    const msg = errors.map((e) => (e && e.message ? e.message : String(e))).join('; ');
    throw new Error(`行情数据源全部失败: ${msg}`);
  }

  const requestedList = Array.isArray(codes) ? codes : [codes];
  const requestedCodes = [...new Set(requestedList.filter(Boolean))];
  const gotCodes = new Set(fulfilled.map((q) => q && q.code).filter(Boolean));
  const failedCodes = requestedCodes.filter((c) => !gotCodes.has(c));

  // Batch envelope: callers need to know which codes are missing, not just whether
  // the batch threw, otherwise a partially failed refresh is indistinguishable from
  // a success. Callers can surface stale styling or trigger a fallback per-row.
  return {
    quotes: fulfilled,
    failedCodes,
    asOf: Date.now(),
    source: 'aggregated',
    timestamp: Date.now()
  };
}

// Session window check shared with the server's filter (tests pin both).
export function _isTradingSessionTime(time, code) {
  const hhmm = chartSecondsToTime(time);
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return false;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  const ranges = code
    ? resolveSessionStrategy(code).getIntradaySessionRanges(new Date(Number(time) * 1000), code)
    : INTRADAY_SESSION_RANGES;
  return ranges.some(([start, end]) => minutes >= start && minutes <= end);
}

// Stock intraday and K-line come only from the server (/api/cache/*). The
// server owns every upstream (Tencent, Eastmoney, AKTools), archives closed
// days and reports stale answers. The browser used to repeat that chain on
// its own, which hid server failures and, on 2026-12-07, ended in the same
// dead Eastmoney hosts anyway.
function _fromServerEnvelope(json, what) {
  if (!json || json.ok !== true || !json.data) {
    throw new Error((json && json.error) || `server ${what} failed`);
  }
  const out = {
    ...json.data,
    stale: !!json.stale,
    generatedAt: json.generatedAt,
    cacheSource: json.source
  };
  if (json.upstreamError) out.upstreamError = json.upstreamError;
  return out;
}

async function _readServerJson(res) {
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`);
  return json;
}

export async function fetchIntraday(code, opts = {}) {
  if (isFutureCode(code)) {
    return fetchFuturesIntraday(code, opts);
  }
  const usp = new URLSearchParams();
  if (opts.cachedOpeningReference === true) {
    // An old backend which does not understand this mode receives no normal
    // code/date, so it fails without falling into an upstream quote request.
    usp.set('cachedOpeningReference','1');
    usp.set('auctionCode',code);
    usp.set('auctionDate',opts.date || '');
  } else {
    usp.set('code', code);
    if (opts.date) usp.set('date', opts.date);
    if (opts.name) usp.set('name', opts.name);
    if (opts.prevClose !== undefined && opts.prevClose !== null) usp.set('prevClose', String(opts.prevClose));
    if (opts.allowLatestTickSource === false) usp.set('allowLatestTickSource', '0');
  }
  const res = await fetch(`/api/cache/intraday?${usp.toString()}`, { signal: opts.signal });
  return _fromServerEnvelope(await _readServerJson(res), 'intraday');
}

function _attachCallerSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort);
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export function fetchKline(code, opts = {}) {
  if (!code) return Promise.reject(new Error('code is required'));
  const period = opts.period || '1d';
  const noCache = Boolean(opts.noCache || opts.forceRefresh || opts.force);
  if (isFutureCode(code)) {
    return fetchFuturesKline(code, period, { ...opts, noCache });
  }
  // Nothing the server could answer: no request at all.
  if (!SERVER_KLINE_CODE_RE.test(String(code)) || !isValidPeriod(period)) return Promise.resolve(null);
  const key = `${code}|${period}`;

  // 1. In-flight dedup: same (code, period) concurrent calls share one promise decoupled from caller signal.
  // A forced (noCache) request must NOT reuse a normal in-flight promise —
  // the caller explicitly wants fresh data, and the in-flight call may be
  // serving from the very cache being bypassed.
  if (!noCache && inflightKline.has(key)) {
    return _attachCallerSignal(inflightKline.get(key), opts.signal);
  }

  // 2. klineCache hit (SWR): return immediately, revalidate in background
  if (!noCache) {
    const cached = klineCacheGet(code, period);
    if (cached) {
      _scheduleKlineRevalidate(code, period, opts);
      return Promise.resolve(cached);
    }
  }

  // 3. Cache miss: create shared promise with independent lifecycle
  const writeToken = {};
  klineWriteOwners.set(key, writeToken);
  const p = (async () => {
    try {
      const data = await _fetchKlineFromServer(code, period, { force: noCache });
      if (klineWriteOwners.get(key) === writeToken && data && data.items && data.items.length) {
        klineCacheSet(code, period, data);
        emitKlineUpdated(code, period, data);
      }
      return data;
    } finally {
      if (klineWriteOwners.get(key) === writeToken) klineWriteOwners.delete(key);
      // Only remove our own entry: a concurrent request may have replaced it.
      if (inflightKline.get(key) === p) {
        inflightKline.delete(key);
      }
    }
  })();
  inflightKline.set(key, p);
  return _attachCallerSignal(p, opts.signal);
}

// `force` asks the server to bypass its cache (it still reuses an answer a
// few seconds old, so repeated reloads cannot hammer upstreams).
async function _fetchKlineFromServer(code, period, { force = false, signal } = {}) {
  const usp = new URLSearchParams();
  usp.set('code', code);
  usp.set('period', period);
  if (force) usp.set('force', '1');
  const res = await fetch(`/api/cache/kline?${usp.toString()}`, { signal });
  return _fromServerEnvelope(await _readServerJson(res), 'kline');
}

const inflightKline = new Map();
// Shared by foreground and SWR requests: superseded responses may return to
// their original caller, but cannot publish over a newer refresh.
const klineWriteOwners = new Map();
const _revalidatingKline = new Set();  // dedup SWR revalidations
const _lastRevalidatedAt = new Map();
const REVALIDATE_MIN_INTERVAL_MS = 30_000;

export function clearKlineRevalidateThrottle() {
  _lastRevalidatedAt.clear();
  _revalidatingKline.clear();
}

function _scheduleKlineRevalidate(code, period, opts = {}) {
  if (opts && opts.revalidate === false) return;
  const key = `${code}|${period}`;
  if (opts && (opts.forceRevalidate || opts.forceRefresh || opts.force)) {
    _lastRevalidatedAt.delete(key);
  }
  const now = Date.now();
  const last = _lastRevalidatedAt.get(key) || 0;
  if (now - last < REVALIDATE_MIN_INTERVAL_MS) return;
  if (_revalidatingKline.has(key)) return;
  _revalidatingKline.add(key);
  _lastRevalidatedAt.set(key, now);
  const writeToken = {};
  klineWriteOwners.set(key, writeToken);
  setTimeout(() => {
    if (klineWriteOwners.get(key) !== writeToken) {
      _revalidatingKline.delete(key);
      return;
    }
    _fetchKlineFromServer(code, period)
      .then((data) => {
        // A stale or empty answer must not replace the bars already shown.
        if (klineWriteOwners.get(key) === writeToken && data && !data.stale &&
            Array.isArray(data.items) && data.items.length) {
          klineCacheSet(code, period, data);
          emitKlineUpdated(code, period, data);
        }
      })
      .catch(() => { /* best-effort */ })
      .finally(() => {
        if (klineWriteOwners.get(key) === writeToken) klineWriteOwners.delete(key);
        _revalidatingKline.delete(key);
      });
  }, 0);
}

// =====================================================================
// klineUpdated event bus (Phase 8 SWR notifications)
// =====================================================================
const _klineUpdatedListeners = new Set();

export function onKlineUpdated(fn) {
  if (typeof fn !== 'function') return () => {};
  _klineUpdatedListeners.add(fn);
  return () => _klineUpdatedListeners.delete(fn);
}

function emitKlineUpdated(code, period, data) {
  for (const fn of _klineUpdatedListeners) {
    try { fn(code, period, data); } catch { /* ignore listener errors */ }
  }
}
