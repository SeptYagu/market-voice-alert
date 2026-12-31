import { filterKlineItemsByDate } from '../src/js/kline.js';
import { chartSecondsToTime, chartTimeToDate, getBeijingDate, shiftCalendarDate } from '../src/js/time.js';
import { computeVwap } from '../src/js/services/quoteMath.js';
import { resolveSessionStrategy, isUsDaylightSavingTime, isEquityHalfDay } from '../src/js/marketSession.js';
import { getOrRefresh, readCache, writeCache } from './cacheStore.js';
import { getCachedKline } from './klineService.js';
import {
  fetchAktoolsHistMinute,
  fetchAktoolsIntradayTicks,
  fetchEastmoneyIntradayTrends,
  fetchTencentFiveDayMinutes,
  fetchTencentIntradayMinutes,
  isAStockCode
} from './marketData.js';
import { normalizeCodeParam, normalizeDateKey, parsePositiveNumber } from './utils.js';
import {
  getSessionEndBeijingMin,
  getSessionStartBeijingMin,
  getGlobalFutureMinBars
} from '../src/js/futures/globalCatalog.js';

const INTRADAY_TTL_MS = 10 * 1000;
const SESSION_RANGES = Object.freeze([
  Object.freeze([9 * 60 + 15, 11 * 60 + 30]),
  Object.freeze([13 * 60, 15 * 60])
]);

function dateKeyToDash(dateKey) {
  return `${dateKey.slice(0, 4)}-${dateKey.slice(4, 6)}-${dateKey.slice(6, 8)}`;
}

export function isHistoricalIntradayDate(dateKey, code, now = new Date()) {
  const strategy = code ? resolveSessionStrategy(code) : null;
  const tradingDay = strategy?.getTradingDay?.(now, code) || getBeijingDate(now);
  const todayKey = String(tradingDay).replace(/-/g, '');
  return /^\d{8}$/.test(dateKey) && dateKey < todayKey;
}

function isTradingSessionTime(time, code, datedRanges) {
  const hhmm = chartSecondsToTime(time);
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return false;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  if (datedRanges || !code) {
    return (datedRanges || SESSION_RANGES).some(([start, end]) => minutes >= start && minutes <= end);
  }
  const strategy = resolveSessionStrategy(code);
  const ranges = (strategy && strategy.getIntradaySessionRanges)
    ? strategy.getIntradaySessionRanges(new Date(Number(time) * 1000), code)
    : SESSION_RANGES;
  return ranges.some(([start, end]) => minutes >= start && minutes <= end);
}

export function filterIntradaySessions(data, selectedDate, code) {
  if (!data || !Array.isArray(data.items)) return data;
  const targetCode = code || data.code;
  const strategy = targetCode ? resolveSessionStrategy(targetCode) : null;
  // Bars carry Beijing wall-clock seconds, not instants. Use the selected
  // exchange trading date (including US bars after Beijing midnight).
  const datedRanges = selectedDate && ['stock_hk', 'stock_us'].includes(strategy?.assetType)
    ? strategy.getIntradaySessionRanges(new Date(`${selectedDate}T16:00:00Z`), targetCode, selectedDate) : null;
  return {
    ...data,
    items: data.items.filter((it) => {
      if (!it || !Number.isFinite(Number(it.time))) return false;
      if (selectedDate) {
        const itemTradingDay = (strategy && strategy.getTradingDay)
          ? strategy.getTradingDay(it.time)
          : chartTimeToDate(it.time);
        if (itemTradingDay !== selectedDate) return false;
      }
      return isTradingSessionTime(it.time, targetCode, datedRanges);
    })
  };
}

function hasItems(data) {
  return !!(data && Array.isArray(data.items) && data.items.length);
}

function percent(close, prevClose) {
  const c = Number(close);
  const pc = Number(prevClose);
  if (!Number.isFinite(c) || !Number.isFinite(pc) || pc <= 0) return 0;
  return (c / pc - 1) * 100;
}

function decorateKlineIntraday(data, opts = {}) {
  if (!data || !Array.isArray(data.items)) return data;
  const prevClose = Number(opts.prevClose);
  let cumVolume = 0;
  let cumAmount = 0;
  const items = data.items.map((it) => {
    const pct = percent(it.close, prevClose);
    const vol = Number(it.volume) || 0;
    const amt = Number(it.amount) || 0;
    cumVolume += vol;
    cumAmount += amt;

    let avgPrice = Number(it.avgPrice);
    if (!Number.isFinite(avgPrice) || avgPrice <= 0) {
      avgPrice = computeVwap(cumAmount, cumVolume, it.close);
    }

    return {
      ...it,
      price: Number(it.close),
      avgPrice: Number.isFinite(avgPrice) && avgPrice > 0 ? avgPrice : 0,
      preClose: prevClose || 0,
      percent: pct,
      changePercent: pct
    };
  });
  return {
    code: opts.code,
    name: opts.name || data.name || opts.code,
    source: opts.source || 'eastmoney-kline-1m',
    preClose: prevClose || 0,
    items
  };
}

function prevCloseKey(prevClose) {
  const value = parsePositiveNumber(prevClose, 0);
  return String(value.toFixed(4)).replace(/\./g, 'p');
}

function beijingStamp(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).formatToParts(new Date(Number(ms)));
  const pick = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  return {
    date: `${pick('year')}-${String(pick('month')).padStart(2, '0')}-${String(pick('day')).padStart(2, '0')}`,
    minutes: pick('hour') * 60 + pick('minute')
  };
}

// A snapshot captured while the session was still running only contains part
// of the day (e.g. fetched at 10:30 -> chart shows "morning only" forever,
// and its last close never matches the daily K-line). Snapshots generated on
export function isHistoricalSnapshotComplete(generatedAtMs, dateDash, data, code) {
  if (data?.archiveComplete === false) return false;
  const targetCode = code || data?.code;
  const strategy = targetCode ? resolveSessionStrategy(targetCode) : null;
  const assetType = strategy?.assetType;

  if (assetType === 'stock_us' || assetType === 'stock_hk') {
    const items = data?.items;
    const n = Number(generatedAtMs);
    if (!Array.isArray(items) || items.length < 2 || !Number.isFinite(n) || n <= 0) return false;
    const ranges = strategy.getIntradaySessionRanges(new Date(`${dateDash}T16:00:00Z`), targetCode, dateDash);
    const startMin = ranges[0]?.[0];
    const endMin = ranges.at(-1)?.[1];
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) return false;
    const closeDate = assetType === 'stock_us' ? shiftCalendarDate(dateDash, 1) : dateDash;
    const first = items[0];
    const last = items[items.length - 1];
    if (chartTimeToDate(first.time) !== dateDash || chartTimeToDate(last.time) !== closeDate) return false;
    const minutesOf = (item) => {
      const [hour, minute] = chartSecondsToTime(item.time).split(':').map(Number);
      return hour * 60 + minute;
    };
    const firstMin = minutesOf(first);
    const lastMin = minutesOf(last);
    if (!Number.isFinite(firstMin) || !Number.isFinite(lastMin) ||
        firstMin < startMin || firstMin > startMin + 15 || lastMin < endMin - 5) return false;
    if (lastMin > endMin && isEquityHalfDay(assetType, dateDash)) return false;
    const stamp = beijingStamp(n);
    return stamp.date > closeDate || (stamp.date === closeDate && stamp.minutes >= endMin + 5);
  }

  if (assetType === 'futures_global') {
    const nextDate = shiftCalendarDate(dateDash, 1);
    const n = Number(generatedAtMs);
    if (!Number.isFinite(n) || n <= 0) return false;
    const stamp = beijingStamp(n);
    if (stamp.date < nextDate) return false;

    const items = data?.items;
    const minRequiredBars = getGlobalFutureMinBars(targetCode);
    if (!Array.isArray(items) || items.length < minRequiredBars) return false;

    const lastItem = items[items.length - 1];
    const sessionDateObj = new Date(typeof lastItem.time === 'number' ? lastItem.time * 1000 : lastItem.time);
    const dst = isUsDaylightSavingTime(sessionDateObj);
    const endMin = getSessionEndBeijingMin(targetCode, dst);
    const startMin = getSessionStartBeijingMin(targetCode, dst);

    if (stamp.date === nextDate && stamp.minutes < endMin + 5) return false;

    // Head check: first item must be on trading day dateDash and within 15 minutes of session start
    const firstItem = items[0];
    const firstDate = chartTimeToDate(firstItem.time);
    if (firstDate !== dateDash) return false;
    const firstHhmm = chartSecondsToTime(firstItem.time);
    const [fh, fmi] = firstHhmm.split(':').map(Number);
    const firstMin = fh * 60 + fmi;
    if (firstMin > startMin + 15) return false;

    // Tail check: last item must be on nextDate and within 15 minutes of session close
    const lastDate = chartTimeToDate(lastItem.time);
    if (lastDate !== nextDate) return false;
    const lastHhmm = chartSecondsToTime(lastItem.time);
    const [lh, lmi] = lastHhmm.split(':').map(Number);
    const lastMin = lh * 60 + lmi;
    return lastMin >= endMin - 15;
  }

  // A-share default:
  if (!data?.items?.some((item) =>
    chartTimeToDate(item.time) === dateDash && chartSecondsToTime(item.time) === '15:00')) return false;
  const n = Number(generatedAtMs);
  if (!Number.isFinite(n) || n <= 0) return false;
  const stamp = beijingStamp(n);
  if (stamp.date !== dateDash) return true;
  return stamp.minutes >= 15 * 60 + 5;
}

// ---------------------------------------------------------------------------
// Archive cache
//
// One file per code and trading day: intraday/{code}/{YYYYMMDD}.json. The key
// used to include the caller's prevClose, so a slightly different prevClose
// missed an archive that already existed; those legacy files are still read
// (never written) so archives made before the rewrite keep working.
// ---------------------------------------------------------------------------

export function intradayArchiveParts(code, dateKey) {
  return ['intraday', code, `${dateKey}.json`];
}

function legacyArchiveParts(code, dateKey, prevClose) {
  const keys = [...new Set([prevCloseKey(prevClose), prevCloseKey(0)])];
  const out = [];
  for (const key of keys) {
    out.push(['intraday', code, `${dateKey}-${key}.json`]);
    out.push(['intraday', code, `${dateKey}-historical-${key}.json`]);
    out.push(['intraday', code, `${dateKey}-latest-${key}.json`]);
  }
  return out;
}

function toSnapshot(cached, ttlMs = INTRADAY_TTL_MS) {
  if (!cached || !Object.prototype.hasOwnProperty.call(cached, 'data') || !cached.data) return null;
  return { generatedAt: cached.generatedAt, ttlMs: cached.ttlMs || ttlMs, data: cached.data };
}

// Best stored snapshot for a day: a complete archive wins over a partial one,
// a partial one over nothing. `includeCurrent: false` skips the current key
// (getOrRefresh already serves that one stale on failure).
async function readStoredSnapshot(code, dateKey, prevClose, { includeCurrent = true } = {}) {
  const dateDash = dateKeyToDash(dateKey);
  const candidates = includeCurrent
    ? [intradayArchiveParts(code, dateKey), ...legacyArchiveParts(code, dateKey, prevClose)]
    : legacyArchiveParts(code, dateKey, prevClose);
  let partial = null;
  for (const parts of candidates) {
    const snapshot = toSnapshot(await readCache(parts));
    if (!snapshot) continue;
    if (hasItems(snapshot.data) &&
        isHistoricalSnapshotComplete(snapshot.generatedAt, dateDash, snapshot.data, code)) {
      return { ...snapshot, complete: true };
    }
    if (!partial || (!hasItems(partial.data) && hasItems(snapshot.data))) partial = snapshot;
  }
  return partial ? { ...partial, complete: false } : null;
}

export async function hasCompleteIntradayArchive(code, dateDash) {
  const stored = await readStoredSnapshot(code, dateDash.replace(/-/g, ''), 0);
  return stored?.complete === true;
}

function canUseIntradayArchive(dateKey, code, now) {
  if (isHistoricalIntradayDate(dateKey, code, now)) return true;
  if (!/^(sh|sz|bj)\d{6}$/.test(code)) return false;
  const stamp = beijingStamp(now.getTime());
  return dateKey === stamp.date.replace(/-/g, '') && stamp.minutes >= 15 * 60 + 5;
}

// Writes complete past days and today's closed A-share session. Used by the
// Tencent five-day source and the close-time job. Returns the dates written.
export async function archiveIntradayDays(code, days, { now = new Date(), skipDate = '' } = {}) {
  const written = [];
  const normalizedCode = normalizeCodeParam(code);
  if (!normalizedCode || !Array.isArray(days)) return written;
  const generatedAt = now.getTime();
  for (const day of days) {
    if (!day || typeof day.date !== 'string' || day.date === skipDate) continue;
    const dateKey = day.date.replace(/-/g, '');
    if (!canUseIntradayArchive(dateKey, normalizedCode, now)) continue;
    const data = filterIntradaySessions(day, day.date, normalizedCode);
    if (!hasItems(data) || !isHistoricalSnapshotComplete(generatedAt, day.date, data, normalizedCode)) continue;
    const existing = await readStoredSnapshot(normalizedCode, dateKey, day.preClose);
    if (existing && existing.complete) continue;
    await writeCache(intradayArchiveParts(normalizedCode, dateKey), {
      generatedAt,
      ttlMs: INTRADAY_TTL_MS,
      data: { ...data, archiveComplete: true }
    }, { skipPrune: true });
    written.push(day.date);
  }
  return written;
}

// ---------------------------------------------------------------------------
// Sources
//
// The order is data, not control flow. `live` sources may serve the session
// that is still trading; `historical` sources may serve a closed past day.
// 2026-12-07: every Eastmoney host and AKTools (which wraps Eastmoney) failed
// from the VPS for hours, so a past day that had never been archived could
// not be shown at all. Tencent day/query covers the last five trading days
// and does not depend on Eastmoney, so it leads the historical chain.
// ---------------------------------------------------------------------------

async function fromTencentFiveDay(ctx) {
  const days = await fetchTencentFiveDayMinutes(ctx.common);
  try {
    await archiveIntradayDays(ctx.code, days, { now: ctx.now, skipDate: ctx.selectedDate });
  } catch (e) {
    // Backfilling neighbours is best-effort; the requested day still counts.
    if (e && e.name === 'AbortError') throw e;
  }
  return days.find((day) => day.date === ctx.selectedDate) || null;
}

async function fromMinuteKline(ctx) {
  const klineResult = await getCachedKline({
    code: ctx.code,
    period: '1m',
    signal: ctx.common.signal
  });
  const klineData = klineResult && klineResult.data;
  // Today: only trust a freshly fetched 1-minute source. A stale kline cache
  // is older than the intraday snapshot and must not shadow it. Past days
  // still accept stale kline data — that is how closing archives recover.
  if (!klineData || (ctx.live && klineResult.source !== 'network')) return null;
  const items = filterKlineItemsByDate(klineData.items, ctx.selectedDate, ctx.code);
  const decorated = decorateKlineIntraday({ ...klineData, items }, ctx.common);
  const filtered = filterIntradaySessions(decorated, ctx.selectedDate, ctx.code);
  if (!hasItems(filtered)) return null;
  // A stale-served kline cache whose generatedAt is same-day after the close
  // is still a complete archive; completeness is decided by the data.
  const archiveComplete = isHistoricalSnapshotComplete(klineResult.generatedAt, ctx.selectedDate, filtered, ctx.code);
  return { ...filtered, upstreamStale: !archiveComplete && !!klineResult.stale, archiveComplete };
}

export const INTRADAY_SOURCES = Object.freeze([
  Object.freeze({ id: 'tencent-minute', live: true, historical: false, fetch: (ctx) => fetchTencentIntradayMinutes(ctx.common) }),
  Object.freeze({ id: 'tencent-5day', live: true, historical: true, fetch: fromTencentFiveDay }),
  Object.freeze({ id: 'eastmoney-trends2', live: true, historical: false, fetch: (ctx) => fetchEastmoneyIntradayTrends(ctx.common) }),
  // AKShare stock_intraday_em goes through Eastmoney's push2 SSE, which is
  // frequently reset; opt in with ENABLE_AKTOOLS_INTRADAY_TICKS=1.
  Object.freeze({
    id: 'aktools-stock_intraday_em',
    live: true,
    historical: false,
    enabled: () => process.env.ENABLE_AKTOOLS_INTRADAY_TICKS === '1',
    fetch: (ctx) => fetchAktoolsIntradayTicks(ctx.common)
  }),
  Object.freeze({ id: 'aktools-stock_zh_a_hist_min_em', live: true, historical: true, fetch: (ctx) => fetchAktoolsHistMinute(ctx.common) }),
  Object.freeze({ id: 'eastmoney-kline-1m', live: true, historical: true, preFiltered: true, fetch: fromMinuteKline })
]);

function emptyResultError(message) {
  const err = new Error(message);
  err.emptyResult = true;
  return err;
}

async function fetchIntradayNetwork(ctx) {
  const errors = [];
  for (const source of INTRADAY_SOURCES) {
    if (ctx.live ? !source.live : !source.historical) continue;
    if (source.enabled && !source.enabled()) continue;
    try {
      const data = await source.fetch(ctx);
      if (!data) continue;
      const filtered = source.preFiltered ? data : filterIntradaySessions(data, ctx.selectedDate, ctx.code);
      if (hasItems(filtered)) return filtered;
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      errors.push({ source: source.id, error: e });
    }
  }
  if (errors.length) {
    const details = errors.map(({ source, error }) => `${source}: ${error && error.message ? error.message : error}`).join('; ');
    throw new Error(`分时数据源全部失败: ${details}`);
  }
  // Every source answered but none had this day: nothing to cache. An empty
  // result written to disk would shadow a later successful fetch.
  throw emptyResultError(`${ctx.selectedDate} 暂无分时数据`);
}

const SOURCES_WITHOUT_PREV_CLOSE = new Set([
  'aktools-stock_intraday_em', 'aktools-stock_zh_a_hist_min_em', 'eastmoney-kline-1m'
]);

// These sources have no session previous close; a positive close in an old
// shared snapshot came from its first caller. Never override Tencent/trends2
// snapshots with a positive close, because those may carry upstream values.
function applyFallbackPrevClose(data, prevClose) {
  if (!data || !Array.isArray(data.items)) return data;
  const hasStoredClose = Number(data.preClose) > 0;
  if (hasStoredClose && !SOURCES_WITHOUT_PREV_CLOSE.has(data.source)) return data;
  const pc = parsePositiveNumber(prevClose, 0);
  if (!pc && !hasStoredClose) return data;
  return {
    ...data,
    preClose: pc,
    items: data.items.map((it) => {
      const pct = percent(it && it.close, pc);
      return { ...it, preClose: pc, percent: pct, changePercent: pct };
    })
  };
}

export async function getCachedIntraday({
  code: rawCode,
  date,
  name,
  prevClose,
  allowLatestTickSource = true,
  signal,
  now = new Date()
} = {}) {
  const code = normalizeCodeParam(rawCode);
  const dateKey = normalizeDateKey(date);
  if (!code || !dateKey) {
    const err = new Error('Invalid code or date');
    err.statusCode = 400;
    throw err;
  }

  const selectedDate = dateKeyToDash(dateKey);
  const historical = isHistoricalIntradayDate(dateKey, code, now);
  const live = allowLatestTickSource && !historical;
  const archiveEligible = canUseIntradayArchive(dateKey, code, now);
  const ctx = {
    code,
    dateKey,
    selectedDate,
    live,
    now,
    // A single refresh is shared by all callers for this code and date.
    common: { code, name: code, date: selectedDate, signal }
  };
  const finish = (result, extraStale = false) => ({
    ...result,
    stale: !!(result.stale || (result.data && result.data.upstreamStale) || extraStale),
    data: applyFallbackPrevClose({
      ...result.data,
      name: name || (result.data && result.data.name) || code
    }, prevClose)
  });

  if (!live || archiveEligible) {
    const stored = await readStoredSnapshot(code, dateKey, prevClose);
    if (stored && stored.complete) {
      return finish({ source: 'cache', stale: false, generatedAt: stored.generatedAt, ttlMs: stored.ttlMs, data: stored.data });
    }
  }

  try {
    const result = await getOrRefresh(
      intradayArchiveParts(code, dateKey),
      INTRADAY_TTL_MS,
      () => fetchIntradayNetwork(ctx),
      { skipPrune: true }
    );
    return finish(result, historical && result.data && result.data.archiveComplete === false);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const message = err && err.message ? err.message : String(err);
    // getOrRefresh already fell back to the current key; try the legacy keys
    // written before the rewrite before giving up.
    const legacy = await readStoredSnapshot(code, dateKey, prevClose, { includeCurrent: false });
    if (legacy && hasItems(legacy.data)) {
      return finish({
        source: 'stale',
        stale: !legacy.complete,
        generatedAt: legacy.generatedAt,
        ttlMs: legacy.ttlMs,
        data: legacy.data,
        upstreamError: message
      });
    }
    if (err && err.emptyResult) {
      return finish({
        source: 'network',
        stale: false,
        generatedAt: Date.now(),
        ttlMs: INTRADAY_TTL_MS,
        data: { code, name: code, source: 'none', preClose: parsePositiveNumber(prevClose, 0), items: [] }
      });
    }
    throw err;
  }
}

// A reduction of the existing intraday response, not a new market-data source.
// Never calls getOrRefresh, recordChartView, a provider, or a cache write/touch.
export async function getCachedOpeningReference({ code: rawCode, date, now = new Date() } = {}) {
  const code = normalizeCodeParam(rawCode);
  if (!isAStockCode(code) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0,10) !== date || date > getBeijingDate(now)) {
    const error = new Error('Invalid A-share code or date');
    error.statusCode = 400; throw error;
  }
  const empty = {source:'cache',stale:false,ttlMs:0,data:{code,source:'none',items:[]}};
  const saved = await readCache(intradayArchiveParts(code,date.replace(/-/g,'')), {skipTouch:true});
  const data = saved?.data, first = data?.items?.[0];
  if (!data || data.code !== code || !['tencent-minute','tencent-5day'].includes(data.source) ||
      data.stale || data.upstreamStale || !Number.isFinite(Number(saved.generatedAt)) ||
      Number(saved.generatedAt) < Date.parse(date+'T09:26:00+08:00') ||
      !first || chartTimeToDate(first.time)!==date || chartSecondsToTime(first.time)!=='09:30' ||
      typeof first.volume !== 'number' || !Number.isFinite(first.volume) || first.volume<=0) return empty;
  return {source:'cache',stale:false,ttlMs:0,generatedAt:saved.generatedAt,
    data:{code,source:data.source,items:[{time:first.time,volume:first.volume}]}};
}
