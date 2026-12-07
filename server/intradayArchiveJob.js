// Close-time intraday archive.
//
// 2026-12-07 a stock's past day could not be shown: nobody had opened its
// intraday chart after that close, so no archive existed, and every source
// able to rebuild a past day depended on Eastmoney, which was unreachable.
// After each close this job fetches Tencent's five-day minute data once per
// recently viewed A-share code and archives every complete day, so a later
// outage cannot leave a hole for codes people actually look at.

import { getBeijingClockParts, getBeijingDate } from '../src/js/time.js';
import { readCache, writeCache } from './cacheStore.js';
import { archiveIntradayDays } from './intradayService.js';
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

const registry = createJobRegistry();
let state = null; // { codes: Map<code, lastViewedMs>, lastArchiveDate }
let loading = null;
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
      state = { codes, lastArchiveDate: (state && state.lastArchiveDate) || data.lastArchiveDate || '', loaded: true };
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

async function persistState() {
  const current = await loadState();
  pruneCodes(current.codes, Date.now());
  await writeCache(META_PARTS, {
    data: { codes: Object.fromEntries(current.codes), lastArchiveDate: current.lastArchiveDate }
  }, { skipPrune: true });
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

// Archives every complete past day for the given codes (default: recently
// viewed). Returns { codes, archived: { code: [dates] }, failed: [codes] }.
export async function runIntradayArchive({ codes, now = new Date(), fetchDays = fetchTencentFiveDayMinutes } = {}) {
  const list = Array.isArray(codes) ? codes : await getRecentChartCodes(now.getTime());
  const archived = {};
  const failed = [];
  await mapLimit(list, CONCURRENCY, async (code) => {
    try {
      const days = await fetchDays({ code });
      const written = await archiveIntradayDays(code, days, { now });
      if (written.length) archived[code] = written;
    } catch {
      failed.push(code);
    }
  });
  return { codes: list.length, archived, failed };
}

export async function maybeRunScheduledArchive({ now = new Date(), logger = console } = {}) {
  const today = getBeijingDate(now);
  const clock = getBeijingClockParts(now);
  if (clock.hour * 60 + clock.minute < RUN_AFTER_MINUTES) return null;
  const current = await loadState();
  if (current.lastArchiveDate === today) return null;
  if (!(await isTradingDay(today))) return null;
  return registry.start('intraday-archive', async () => {
    const result = await runIntradayArchive({ now });
    current.lastArchiveDate = today;
    await persistState();
    if (logger && logger.info) {
      const days = Object.values(result.archived).reduce((n, dates) => n + dates.length, 0);
      logger.info(`intraday archive ${today}: ${result.codes} codes, ${days} days written, ${result.failed.length} failed`);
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
