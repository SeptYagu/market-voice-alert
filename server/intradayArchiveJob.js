// Close-time intraday archive.
//
// 2026-12-07 a stock's past day could not be shown: nobody had opened its
// intraday chart after that close, so no archive existed, and every source
// able to rebuild a past day depended on Eastmoney, which was unreachable.
// After each close this job fetches Tencent's five-day minute data for
// recently viewed A-shares and archives every complete day. Codes still
// missing the closing session get one more attempt that same Beijing day.

import { getBeijingClockParts, getBeijingDate } from '../src/js/time.js';
import { readCache, writeCache } from './cacheStore.js';
import { archiveIntradayDays, hasCompleteIntradayArchive } from './intradayService.js';
import { createJobRegistry } from './jobRegistry.js';
import { fetchTencentFiveDayMinutes } from './marketData.js';
import { mapLimit, normalizeCodeParam } from './utils.js';

const META_PARTS = ['meta', 'recent-chart-codes.json'];
const MAX_CODES = 300;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const RUN_AFTER_MINUTES = 15 * 60 + 10;
const CHECK_INTERVAL_MS = 60 * 1000;
const PERSIST_DELAY_MS = 5 * 1000;
const CONCURRENCY = 2;
const RETRY_DELAY_MS = 15 * 60 * 1000;

const registry = createJobRegistry();
let state = null; // { codes: Map<code, lastViewedMs>, lastArchiveDate, retry }
let loading = null;
let persistQueue = Promise.resolve();
let persistTimer = null;
let schedulerTimer = null;

function isArchivableCode(code) {
  return /^(sh|sz|bj)\d{6}$/.test(code);
}

async function loadState() {
  if (state && state.loaded) return state;
  if (!loading) {
    loading = readCache(META_PARTS, { skipTouch: true }).then((cached) => {
      const data = cached && cached.data ? cached.data : {};
      const codes = new Map();
      for (const [code, at] of Object.entries(data.codes || {})) {
        if (isArchivableCode(code) && Number(at) > 0) codes.set(code, Number(at));
      }
      // A view recorded before the file finished loading must not be lost.
      if (state) for (const [code, at] of state.codes) codes.set(code, Math.max(at, codes.get(code) || 0));
      const retry = data.retry;
      state = {
        codes,
        lastArchiveDate: data.lastArchiveDate || '',
        retry: Number.isFinite(retry?.at) && Array.isArray(retry.codes)
          ? { at: retry.at, codes: [...new Set(retry.codes.filter(isArchivableCode))].slice(0, MAX_CODES) }
          : null,
        loaded: true
      };
      return state;
    }).finally(() => { loading = null; });
  }
  return loading;
}

function pruneCodes(codes, nowMs) {
  for (const [code, at] of codes) if (nowMs - at > MAX_AGE_MS) codes.delete(code);
  if (codes.size <= MAX_CODES) return;
  const newest = [...codes.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_CODES);
  codes.clear();
  for (const [code, at] of newest) codes.set(code, at);
}

function persistState(nowMs = Date.now()) {
  // A delayed view write must not replace a newer scheduler checkpoint.
  persistQueue = persistQueue.catch(() => {}).then(async () => {
    const current = await loadState();
    pruneCodes(current.codes, nowMs);
    await writeCache(META_PARTS, {
      data: { codes: Object.fromEntries(current.codes), lastArchiveDate: current.lastArchiveDate, retry: current.retry }
    }, { skipPrune: true });
  });
  return persistQueue;
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistState().catch(() => {});
  }, PERSIST_DELAY_MS);
  persistTimer.unref?.();
}

// Called by the kline/intraday routes. Never throws and never blocks a request.
export function recordChartView(rawCode, nowMs = Date.now()) {
  const code = normalizeCodeParam(rawCode);
  if (!code || !isArchivableCode(code)) return;
  if (!state) state = { codes: new Map(), lastArchiveDate: '', loaded: false };
  state.codes.set(code, nowMs);
  schedulePersist();
}

export async function getRecentChartCodes(nowMs = Date.now()) {
  const current = await loadState();
  pruneCodes(current.codes, nowMs);
  return [...current.codes.keys()];
}

async function isTradingDay(dateDash) {
  const cached = await readCache(['calendar', 'trade-dates.json'], { skipTouch: true });
  const dates = cached && cached.data && Array.isArray(cached.data.dates) ? cached.data.dates : [];
  if (dates.length && dateDash >= dates[0] && dateDash <= dates[dates.length - 1]) return dates.includes(dateDash);
  const day = new Date(`${dateDash}T12:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

// First pass also backfills earlier days. Retrying skips codes whose target
// date was completed by a chart request after the first pass.
export async function runIntradayArchive({
  codes, now = new Date(), fetchDays = fetchTencentFiveDayMinutes, targetDate = '', retry = false, signal
} = {}) {
  const list = Array.isArray(codes) ? codes : await getRecentChartCodes(now.getTime());
  const archived = {};
  const failed = [];
  const missing = [];
  await mapLimit(list, CONCURRENCY, async (code) => {
    if (signal?.aborted) return;
    if (retry && await hasCompleteIntradayArchive(code, targetDate)) return;
    try {
      const days = await fetchDays({ code, signal });
      if (signal?.aborted) return;
      const written = await archiveIntradayDays(code, days, { now });
      if (written.length) archived[code] = written;
    } catch {
      failed.push(code);
    }
    if (targetDate && !archived[code]?.includes(targetDate) && !await hasCompleteIntradayArchive(code, targetDate)) {
      missing.push(code);
    }
  });
  return { codes: list.length, archived, failed, missing };
}

export async function maybeRunScheduledArchive({ now = new Date(), logger = console } = {}) {
  const today = getBeijingDate(now);
  const nowMs = now.getTime();
  const clock = getBeijingClockParts(now);
  if (clock.hour * 60 + clock.minute < RUN_AFTER_MINUTES) return null;
  const current = await loadState();
  const retryReady = () => current.retry?.codes.length && nowMs >= current.retry.at;
  if (current.lastArchiveDate === today && !retryReady()) return null;
  if (!(await isTradingDay(today))) return null;
  return registry.start('intraday-archive', async (job) => {
    const retry = current.lastArchiveDate === today;
    if (retry && !retryReady()) return null;
    const result = await runIntradayArchive({
      codes: retry ? current.retry.codes : undefined, now, targetDate: today, retry, signal: job.signal
    });
    if (!await job.commit(async () => {
      current.lastArchiveDate = today;
      current.retry = !retry && result.missing.length
        ? { at: nowMs + RETRY_DELAY_MS, codes: result.missing }
        : null;
      await persistState(nowMs);
    })) return null;
    if (logger && logger.info) {
      const days = Object.values(result.archived).reduce((n, dates) => n + dates.length, 0);
      logger.info(`intraday archive ${today}${retry ? ' retry' : ''}: ${result.codes} codes, ${days} days written, ${result.failed.length} failed, ${result.missing.length} missing`);
    }
    return result;
  });
}

export function startIntradayArchiveScheduler({ logger = console } = {}) {
  if (schedulerTimer) return;
  const tick = () => {
    maybeRunScheduledArchive({ logger }).catch((err) => {
      if (logger && logger.warn) logger.warn(`intraday archive failed: ${err && err.message ? err.message : err}`);
    });
  };
  schedulerTimer = setInterval(tick, CHECK_INTERVAL_MS);
  schedulerTimer.unref?.();
  tick();
}

export function stopIntradayArchiveScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}

export const _internal = {
  reset() {
    state = null;
    loading = null;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = null;
  },
  persistState
};
