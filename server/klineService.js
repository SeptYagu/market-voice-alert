import { toEastmoneySecId } from '../src/js/parser.js';
import {
  buildTencentKlineUrl,
  buildTencentYearKlineUrl,
  getLastKlineDate,
  parseEastmoneyKline,
  parseTencentKlineAssignment,
  parseTencentKline,
  periodToKlt
} from '../src/js/kline.js';
import { chartTimeToDate, getBeijingDate } from '../src/js/time.js';
import { resolveLatestTradingDate, shiftTradingDate } from '../src/js/tradeCalendar.js';
import { getOrRefresh, readCache } from './cacheStore.js';
import { beijingDateKey, fetchWithTimeout, normalizeCodeParam, normalizeDateKey, sanitizeSegment } from './utils.js';

const MINUTE_KLINE_TTL_MS = 2 * 60 * 1000;
const LONG_KLINE_TTL_MS = 60 * 60 * 1000;
const MINUTE_PERIODS = new Set(['1m', '5m', '15m', '30m', '60m']);
const KLINE_FIELDS1 = 'f1,f2,f3,f4,f5,f6';
const KLINE_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
const EASTMONEY_FAILURE_LIMIT = 3;
const EASTMONEY_COOLDOWN_MS = 60 * 1000;
const EASTMONEY_MAX_COOLDOWN_MS = 10 * 60 * 1000;
// A healthy Eastmoney answers a 1000-bar request well under a second.
const EASTMONEY_DEFAULT_TIMINGS = Object.freeze({ attemptMs: 4000, budgetMs: 6000 });
let eastmoneyTimings = { ...EASTMONEY_DEFAULT_TIMINGS };
let eastmoneyTrips = 0;
let eastmoneyProbeInFlight = false;
let eastmoneyGeneration = 0;
const TENCENT_MIN_REQUEST_INTERVAL_MS = 175;
const TENCENT_WAF_COOLDOWN_MS = 30 * 1000;
let eastmoneyFailures = 0;
let eastmoneyDisabledUntil = 0;
let nextTencentRequestAt = 0;
let tencentModernDisabledUntil = 0;
let tencentLegacyDisabledUntil = 0;

async function waitForTencentSlot(kind) {
  const now = Date.now();
  const disabledUntil = kind === 'modern' ? tencentModernDisabledUntil : tencentLegacyDisabledUntil;
  if (now < disabledUntil) {
    throw new Error(`Tencent ${kind} kline temporarily blocked by WAF`);
  }
  const startAt = Math.max(now, nextTencentRequestAt);
  nextTencentRequestAt = startAt + TENCENT_MIN_REQUEST_INTERVAL_MS;
  const delayMs = startAt - now;
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function buildEastmoneyKlineUrl(code, period, host = 'push2his.eastmoney.com') {
  const secid = toEastmoneySecId(code);
  const klt = periodToKlt(period);
  if (!secid || klt === null) return null;
  const url = new URL(`https://${host}/api/qt/stock/kline/get`);
  url.searchParams.set('secid', secid);
  url.searchParams.set('klt', String(klt));
  url.searchParams.set('fqt', '1');
  url.searchParams.set('lmt', '1000');
  url.searchParams.set('beg', '0');
  url.searchParams.set('end', '20500000');
  url.searchParams.set('fields1', KLINE_FIELDS1);
  url.searchParams.set('fields2', KLINE_FIELDS2);
  return url.toString();
}

function toAbsoluteTencentUrl(relativeUrl) {
  if (!relativeUrl) return null;
  if (relativeUrl.startsWith('/api/qq-kline-min')) {
    return `https://ifzq.gtimg.cn${relativeUrl.replace(/^\/api\/qq-kline-min/, '')}`;
  }
  if (relativeUrl.startsWith('/api/qq-kline')) {
    return `https://web.ifzq.gtimg.cn${relativeUrl.replace(/^\/api\/qq-kline/, '')}`;
  }
  return null;
}

async function fetchJson(url, signal, headers = {}) {
  const res = await fetchWithTimeout(url, { signal, headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

async function fetchText(url, signal, headers = {}) {
  const res = await fetchWithTimeout(url, { signal, headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

export function getKlineTtlMs(period) {
  return MINUTE_PERIODS.has(period) ? MINUTE_KLINE_TTL_MS : LONG_KLINE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Sources. Each returns parsed kline data with items, or throws.
// ---------------------------------------------------------------------------

function tripEastmoneyBreaker() {
  eastmoneyGeneration += 1;
  eastmoneyProbeInFlight = false;
  eastmoneyFailures = Math.max(eastmoneyFailures, EASTMONEY_FAILURE_LIMIT);
  eastmoneyTrips += 1;
  // A host that stays down is retried less and less often: 1, 2, 4 … 10 min.
  const cooldown = Math.min(EASTMONEY_COOLDOWN_MS * 2 ** (eastmoneyTrips - 1), EASTMONEY_MAX_COOLDOWN_MS);
  eastmoneyDisabledUntil = Date.now() + cooldown;
}

function resetEastmoneyBreakerState() {
  eastmoneyGeneration += 1;
  eastmoneyFailures = 0;
  eastmoneyDisabledUntil = 0;
  eastmoneyTrips = 0;
  eastmoneyProbeInFlight = false;
}

// 2026-12-07: with every Eastmoney host unreachable from the VPS, each request
// waited for 3 hosts x 2 attempts x the 12 s default timeout before Tencent
// was asked (first K-line after a restart took over 30 s), the breaker needed
// three such requests to open, and after its cooldown it closed completely,
// so the slow cycle repeated every minute. Now:
// - each attempt has a short timeout and the whole source a time budget;
// - a round in which no host answered at all (connect failures/timeouts)
//   opens the breaker at once; HTTP errors still count one strike per round;
// - after the cooldown a single request probes Eastmoney (others skip it),
//   and a failed probe reopens the breaker with a doubled cooldown.
async function fetchEastmoneyKlineSource(code, period, signal) {
  signal?.throwIfAborted();
  if (!buildEastmoneyKlineUrl(code, period)) throw new Error('Eastmoney kline: unsupported code');
  const generation = eastmoneyGeneration;
  let probing = false;
  if (eastmoneyFailures >= EASTMONEY_FAILURE_LIMIT) {
    if (Date.now() < eastmoneyDisabledUntil || eastmoneyProbeInFlight) throw new Error('Eastmoney kline breaker open');
    eastmoneyProbeInFlight = true;
    probing = true;
  }
  try {
    // 2026-09-10: the push2his main host drops programmatic connections
    // (socket resets, 0/10 in live probes) while the 90.push2his mirror is
    // healthy (9/10). Rotate hosts and only count one failure after a full
    // host round fails, so a single bad round does not trip the breaker.
    const hosts = ['push2his.eastmoney.com', '90.push2his.eastmoney.com', 'push2delay.eastmoney.com'];
    const deadline = performance.now() + eastmoneyTimings.budgetMs;
    let lastRoundError = null;
    let answered = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const [index, host] of hosts.entries()) {
        const remaining = deadline - performance.now();
        // The underlying timeout rounds to no less than one millisecond.
        // A sub-millisecond balance cannot fit another network attempt.
        if (remaining < 1) break;
        // Give every primary/mirror a slot before retrying any host. Keep the
        // deadline across both rounds and share what is left among this round's hosts.
        const timeoutMs = Math.min(eastmoneyTimings.attemptMs, Math.ceil(remaining / (hosts.length - index)));
        try {
          const res = await fetchWithTimeout(buildEastmoneyKlineUrl(code, period, host), {
            signal,
            timeoutMs,
            headers: { referer: 'https://quote.eastmoney.com/', 'user-agent': 'Mozilla/5.0' }
          });
          answered = true;
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const parsed = parseEastmoneyKline(await res.json());
          signal?.throwIfAborted();
          if (parsed && parsed.items && parsed.items.length) {
            if (generation === eastmoneyGeneration) resetEastmoneyBreakerState();
            return parsed;
          }
          lastRoundError = new Error('Empty Eastmoney kline response');
        } catch (e) {
          // Reading the body can also reject with AbortError on a local timeout.
          signal?.throwIfAborted();
          lastRoundError = e;
        }
      }
    }
    // An older request can still return data, but only the current generation
    // can close the breaker, extend cooldown, or release a half-open probe.
    if (generation === eastmoneyGeneration) {
      if (!answered || probing) {
        tripEastmoneyBreaker();
      } else {
        eastmoneyFailures += 1;
        if (eastmoneyFailures >= EASTMONEY_FAILURE_LIMIT) tripEastmoneyBreaker();
      }
    }
    throw lastRoundError || new Error('Eastmoney kline failed');
  } finally {
    if (probing && generation === eastmoneyGeneration) eastmoneyProbeInFlight = false;
  }
}

async function fetchTencentModernKlineSource(code, period, signal) {
  const currentYear = Number(beijingDateKey().slice(0, 4));
  const modernUrl = buildTencentYearKlineUrl(code, currentYear);
  let modernError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await waitForTencentSlot('modern');
      const text = await fetchText(modernUrl, signal, {
        referer: 'https://gu.qq.com/',
        'user-agent': 'Mozilla/5.0'
      });
      const parsed = parseTencentKlineAssignment(text, period);
      if (!parsed || !parsed.items || !parsed.items.length) throw new Error('Empty Tencent modern kline response');
      if (parsed.items.length < 60) {
        try {
          const prevYearUrl = buildTencentYearKlineUrl(code, currentYear - 1);
          const prevText = await fetchText(prevYearUrl, signal, {
            referer: 'https://gu.qq.com/',
            'user-agent': 'Mozilla/5.0'
          });
          const prevParsed = parseTencentKlineAssignment(prevText, period);
          if (prevParsed && Array.isArray(prevParsed.items) && prevParsed.items.length) {
            const currentTimes = new Set(parsed.items.map((it) => it.time));
            const olderItems = prevParsed.items.filter((it) => !currentTimes.has(it.time));
            parsed.items = [...olderItems, ...parsed.items].sort((a, b) => (a.time < b.time ? -1 : 1));
          }
        } catch {
          // Keep current year items if previous year cannot be reached
        }
      }
      return parsed;
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      modernError = error;
    }
  }
  if (modernError && /HTTP 501/.test(modernError.message || '')) {
    tencentModernDisabledUntil = Math.max(tencentModernDisabledUntil, Date.now() + TENCENT_WAF_COOLDOWN_MS);
  }
  throw modernError || new Error('Tencent modern kline failed');
}

async function fetchTencentLegacyKlineSource(code, period, signal) {
  const txUrl = toAbsoluteTencentUrl(buildTencentKlineUrl(code, { period }));
  if (!txUrl) throw new Error('No available kline upstream');
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await waitForTencentSlot('legacy');
    try {
      const json = await fetchJson(txUrl, signal, {
        referer: 'https://gu.qq.com/',
        'user-agent': 'Mozilla/5.0'
      });
      const parsed = parseTencentKline(json, period);
      if (!parsed || !parsed.items || !parsed.items.length) throw new Error('Empty kline response');
      return parsed;
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      lastError = error;
      if (/HTTP 501/.test(error && error.message || '')) {
        tencentLegacyDisabledUntil = Math.max(tencentLegacyDisabledUntil, Date.now() + TENCENT_WAF_COOLDOWN_MS);
        break;
      }
    }
  }
  throw lastError || new Error('Empty kline response');
}

export const KLINE_SOURCES = Object.freeze([
  Object.freeze({ id: 'eastmoney', fetch: fetchEastmoneyKlineSource }),
  Object.freeze({ id: 'tencent-modern', periods: Object.freeze(['1d']), fetch: fetchTencentModernKlineSource }),
  Object.freeze({ id: 'tencent-legacy', fetch: fetchTencentLegacyKlineSource })
]);

// Walks the sources in order. Without `requiredDate` the first non-empty
// answer wins (momentum scans rely on that). A later bar does not prove that
// `requiredDate` is present. If no answer contains it, return the newest
// usable answer and mark the gap without guessing why the bar is absent.
async function fetchKlineNetwork(code, period, signal, { requiredDate = '' } = {}) {
  let best = null;
  let lastError = null;
  const answered = [];
  for (const source of KLINE_SOURCES) {
    if (source.periods && !source.periods.includes(period)) continue;
    signal?.throwIfAborted();
    try {
      const parsed = await source.fetch(code, period, signal);
      signal?.throwIfAborted();
      if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) continue;
      answered.push(source.id);
      const result = { ...parsed, upstreamSource: source.id };
      if (!requiredDate) return result;
      const lastBarDate = getLastKlineDate(result.items);
      if (hasDailyBar(result, requiredDate)) return withCoverage(result, requiredDate, lastBarDate, false, answered);
      if (!best || lastBarDate > best.lastBarDate) best = { result, lastBarDate };
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
    }
  }
  if (best) return withCoverage(best.result, requiredDate, best.lastBarDate, true, answered);
  throw lastError || new Error('Empty kline response');
}

function hasDailyBar(data, date) {
  return Array.isArray(data?.items) && data.items.some(item => chartTimeToDate(item?.time) === date);
}

function canReuseDailyCoverage(data, requiredDate) {
  return hasDailyBar(data, requiredDate) || (
    data?.coverage?.requiredDate === requiredDate && data.coverage.gap === true
  );
}

function withCoverage(result, requiredDate, lastBarDate, gap, sources) {
  return { ...result, coverage: { requiredDate, lastBarDate, gap, sources: [...sources] } };
}

// The last closed trading day a daily K-line must contain: yesterday's
// trading day while today is a trading day (today's bar may legitimately be
// missing or still forming), otherwise the latest trading day. Uses only the
// cached server calendar; without one the check is skipped rather than
// guessing holidays from weekdays.
export async function resolveRequiredDailyDate(now = new Date()) {
  const cached = await readCache(['calendar', 'trade-dates.json'], { skipTouch: true });
  const dates = cached && cached.data && Array.isArray(cached.data.dates) ? cached.data.dates : [];
  return requiredDailyDateFromCalendar(dates, now);
}

export function requiredDailyDateFromCalendar(dates, now = new Date()) {
  if (!Array.isArray(dates) || !dates.length) return '';
  const today = getBeijingDate(now);
  if (today < dates[0] || today > dates[dates.length - 1]) return '';
  const latest = resolveLatestTradingDate(today, dates);
  return latest === today ? shiftTradingDate(today, -1, dates) : latest;
}

const FORCE_MIN_AGE_MS = Object.freeze({ minute: 10 * 1000, long: 30 * 1000 });

export async function getCachedKline({ code: rawCode, period = '1d', signal, force = false, now = new Date() } = {}) {
  const code = normalizeCodeParam(rawCode);
  const safePeriod = sanitizeSegment(period);
  if (!code || !safePeriod || periodToKlt(safePeriod) === null) {
    const err = new Error('Invalid code or period');
    err.statusCode = 400;
    throw err;
  }
  const requiredDate = safePeriod === '1d' && /^(?:sh|sz|bj)\d{6}$/i.test(code)
    ? await resolveRequiredDailyDate(now) : '';
  const refresh = (forceRefresh) => getOrRefresh(
    ['kline', code, `${safePeriod}.json`],
    getKlineTtlMs(safePeriod),
    () => fetchKlineNetwork(code, safePeriod, signal, { requiredDate }),
    {
      force: forceRefresh,
      // A forced reload still reuses a recent eligible answer so the reload
      // button and the 15 s minute refresh cannot hammer upstreams.
      forceMinAgeMs: MINUTE_PERIODS.has(safePeriod) ? FORCE_MIN_AGE_MS.minute : FORCE_MIN_AGE_MS.long,
      canReuse: requiredDate ? data => canReuseDailyCoverage(data, requiredDate) : undefined
    }
  );
  let result = await refresh(!!force);
  // Momentum may own the shared refresh and stop at the first usable source.
  // If it did not cover our date, try once with the chart's requirement.
  if (requiredDate && result.source === 'network' && !canReuseDailyCoverage(result.data, requiredDate)) {
    result = await refresh(true);
  }
  if (requiredDate && hasDailyBar(result.data, requiredDate)) {
    const { data } = result;
    if (data.coverage?.requiredDate !== requiredDate || data.coverage.gap !== false) {
      return { ...result, data: withCoverage(data, requiredDate, getLastKlineDate(data.items), false,
        data.upstreamSource ? [data.upstreamSource] : []) };
    }
  } else if (result.data?.coverage && (!requiredDate || !canReuseDailyCoverage(result.data, requiredDate))) {
    // Do not present old coverage metadata as checked for another date/market.
    const data = { ...result.data };
    delete data.coverage;
    return { ...result, data };
  }
  return result;
}

export function hasMomentumKlineCoverage(data, targetDate, { allowNoTradeGap = false } = {}) {
  const targetKey = normalizeDateKey(targetDate);
  const items = data && Array.isArray(data.items) ? data.items : [];
  if (!targetKey) return items.length >= 11;
  const usable = items.filter((item) => {
    const itemKey = String(item && item.time || '').replace(/-/g, '').slice(0, 8);
    return itemKey && itemKey <= targetKey;
  });
  if (usable.length < 11) return false;
  if (allowNoTradeGap) return true;
  const lastKey = String(usable.at(-1) && usable.at(-1).time || '').replace(/-/g, '').slice(0, 8);
  return lastKey >= targetKey;
}

export async function getKlineDataForMomentum(code, signal, targetDate) {
  const normalizedCode = normalizeCodeParam(code);
  const parts = ['kline', normalizedCode, '1d.json'];
  const cached = await readCache(parts, { skipTouch: true });
  const authoritativeCache = !!(
    cached &&
    cached.data &&
    cached.data.upstreamSource &&
    Date.now() - Number(cached.generatedAt || 0) < LONG_KLINE_TTL_MS
  );
  if (cached && hasMomentumKlineCoverage(cached.data, targetDate, { allowNoTradeGap: authoritativeCache })) {
    return {
      data: cached.data,
      fresh: true,
      source: 'cache',
      upstreamError: '',
      upstreamSource: cached.data && cached.data.upstreamSource ? cached.data.upstreamSource : 'cache'
    };
  }
  const result = await getOrRefresh(
    parts,
    LONG_KLINE_TTL_MS,
    () => fetchKlineNetwork(normalizedCode, '1d', signal),
    {
      force: true,
      forceMinAgeMs: LONG_KLINE_TTL_MS,
      skipPrune: true,
      skipTouch: true
    }
  );
  return {
    data: result.data,
    // A successful current upstream response can legitimately end before the
    // target date when an otherwise-listed stock was individually suspended.
    fresh: hasMomentumKlineCoverage(result.data, targetDate, {
      allowNoTradeGap: result.source === 'network'
    }),
    source: result.source,
    upstreamError: result.upstreamError || '',
    upstreamSource: result.data && result.data.upstreamSource
      ? result.data.upstreamSource
      : (result.source === 'stale' ? 'stale-cache' : 'cache')
  };
}

export const _internal = {
  getEastmoneyBreakerState: () => ({
    failures: eastmoneyFailures,
    disabledUntil: eastmoneyDisabledUntil,
    trips: eastmoneyTrips,
    probing: eastmoneyProbeInFlight
  }),
  recordEastmoneyFailure: () => {
    eastmoneyFailures += 1;
    if (eastmoneyFailures >= EASTMONEY_FAILURE_LIMIT) tripEastmoneyBreaker();
  },
  resetEastmoneyBreaker: () => {
    resetEastmoneyBreakerState();
    eastmoneyTimings = { ...EASTMONEY_DEFAULT_TIMINGS };
  },
  // Tests shrink the Eastmoney timeouts instead of waiting seconds.
  setEastmoneyTimings: (timings) => { eastmoneyTimings = { ...eastmoneyTimings, ...timings }; },
  expireEastmoneyCooldown: () => { if (eastmoneyDisabledUntil) eastmoneyDisabledUntil = Date.now() - 1; },
  resetTencentCooldowns: () => {
    nextTencentRequestAt = 0;
    tencentModernDisabledUntil = 0;
    tencentLegacyDisabledUntil = 0;
  },
  fetchKlineNetwork
};
