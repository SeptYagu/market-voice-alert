import { createRequestScope } from '../services/requestScope.js';
import {
  calcMA,
  formatCandleColors,
  formatVolumeBars,
  applyLiveTickToKline,
  applyLiveQuoteToKline,
  applyLiveQuoteToIntraday,
  getLastKlineDate,
  PERIOD_LABELS,
  DEFAULT_PERIOD,
  isValidPeriod,
  isMinutePeriod
} from '../kline.js';
import {
  createKlineChart,
  createIntradayChart,
  MA_COLORS
} from '../chart.js';
import { fetchKline, fetchIntraday } from '../api.js';
import { chartTimeToDate, getBeijingDate, getBeijingClockParts } from '../time.js';
import { isFutureCode } from '../futures/instrument.js';
import { hkStockStrategy, isLiveTradeDate, resolveSessionStrategy } from '../marketSession.js';
import { formatCacheAge, intradaySourceLabel } from '../format.js';
import { findMissingTradingDates, resolveStockChartDate } from '../tradeCalendar.js';

export const MA_PERIODS = [5, 10, 20, 60];
// A missing daily bar triggers one forced reload per code in this window.
export const GAP_RELOAD_INTERVAL_MS = 60 * 1000;
const A_SHARE_RE = /^(sh|sz|bj)\d{6}$/i;

export function resolveLiveFallbackDate(code, inst, tradingDates = []) {
  if (isFutureCode(code)) {
    return inst?.selectedTradeDate || getBeijingDate();
  }
  return resolveStockChartDate(tradingDates) || getBeijingDate();
}

// The close of the bar before `date`. With a trading calendar, that bar must
// be the previous trading day: when it is missing, the close two days back
// is the wrong base for the day's percentages, so return null and let the
// server use the intraday source's own previous close.
export function getPrevCloseForDate(items, date, tradingDates = []) {
  if (!Array.isArray(items) || !date) return null;
  let lastPriorBar = null;
  let lastPriorDate = '';
  for (let i = 0; i < items.length; i++) {
    const bar = items[i];
    if (!bar) continue;
    const barDate = chartTimeToDate(bar.time);
    if (!barDate) continue;
    if (barDate < date) {
      lastPriorBar = bar;
      lastPriorDate = barDate;
    } else if (barDate >= date) {
      break;
    }
  }
  if (!lastPriorBar) return null;
  if (findMissingTradingDates(lastPriorDate, date, tradingDates).length) return null;
  const val = Number(lastPriorBar.settle || lastPriorBar.close);
  return Number.isFinite(val) && val > 0 ? val : null;
}

// Prefer the date actually checked by the server; otherwise look for trading
// days between the last two bars (e.g. after appending today's live quote).
export function detectKlineGap(code, data, period, tradingDates) {
  if (period !== '1d' || !A_SHARE_RE.test(String(code || ''))) return [];
  if (data?.coverage?.requiredDate) return data.coverage.gap ? [data.coverage.requiredDate] : [];
  const items = data && Array.isArray(data.items) ? data.items : [];
  if (items.length < 2) return [];
  const prevDate = chartTimeToDate(items[items.length - 2].time);
  const lastDate = chartTimeToDate(items[items.length - 1].time);
  return findMissingTradingDates(prevDate, lastDate, tradingDates);
}

export function rememberRange(inst, ctl, field = '_visibleRange') {
  if (!inst || !ctl || typeof ctl.getVisibleRange !== 'function') return;
  const range = ctl.getVisibleRange();
  if (range) inst[field] = range;
}

export function restoreRangeOrFit(ctl, range) {
  if (!ctl) return;
  if (range && typeof ctl.setVisibleRange === 'function' && ctl.setVisibleRange(range)) return;
  if (typeof ctl.fitContent === 'function') ctl.fitContent();
}

export function createChartState(period = DEFAULT_PERIOD) {
  return {
    ctl: null,
    period,
    klineData: null,
    loading: true,
    error: null,
    abort: null,
    selectedTradeDate: '',
    manualTradeDate: false,
    intradayData: null,
    intradayLoading: false,
    intradayError: null,
    intradayAbort: null,
    intradayRefreshing: false,
    intradayLastFetchAt: 0,
    klineRefreshing: false,
    klineLastReloadAt: 0,
    _visibleRange: null,
    _intradayVisibleRange: null
  };
}

export function applyKlineDataToChart(ctl, inst, data) {
  if (!ctl || !inst || !data) return;
  if (typeof ctl.setPeriod === 'function') ctl.setPeriod(inst.period);
  const activeRange = inst._visibleRange || (typeof ctl.getVisibleRange === 'function' ? ctl.getVisibleRange() : null);
  const followDaily = activeRange && inst.period === '1d' && ctl.isLatestVisible?.();
  const candles = formatCandleColors(data.items, data.code, data.name);
  ctl.setKline(candles);
  ctl.setVolume(formatVolumeBars(data.items));
  ctl.clearMA();
  for (let i = 0; i < MA_PERIODS.length; i++) {
    const n = MA_PERIODS[i];
    const series = calcMA(data.items, n);
    if (series.length) ctl.setMA(n, series, MA_COLORS[i] || '#888');
  }
  if (activeRange) {
    inst._visibleRange = followDaily && candles.length
      ? { ...activeRange, to: candles.at(-1).time }
      : activeRange;
  }
  restoreRangeOrFit(ctl, inst._visibleRange);
}

export function applyIntradayDataToChart(ctl, inst, data) {
  if (!ctl || !inst || !data || !Array.isArray(data.items)) return;
  ctl.setData(data.items);
  // The intraday time scale pins both edges to the session bounds and
  // disables panning, so every load just refits the full 9:30-15:00 session.
  if (typeof ctl.fitContent === 'function') ctl.fitContent();
}

export function applyLiveTickToKlineChart(ctl, inst, quoteOrPrice, now = new Date()) {
  if (!ctl || !inst || !inst.klineData) return;
  // A quote snapshot cannot establish which minute candle owns its price.
  // Minute candles are refreshed from the requested period's OHLCV endpoint.
  if (isMinutePeriod(inst.period)) return;
  const livePrice = Number(
    quoteOrPrice && typeof quoteOrPrice === 'object' ? quoteOrPrice.price : quoteOrPrice
  );
  if (!Number.isFinite(livePrice) || livePrice <= 0) return;
  const effectiveCode = inst.klineData?.code || inst.code || (quoteOrPrice && quoteOrPrice.code);
  const updated = quoteOrPrice && typeof quoteOrPrice === 'object'
    ? applyLiveQuoteToKline(inst.klineData.items, quoteOrPrice, inst.period, effectiveCode, now)
    : applyLiveTickToKline(inst.klineData.items, livePrice, inst.period);
  if (updated === inst.klineData.items) return;
  inst.klineData = { ...inst.klineData, items: updated };
  const last = updated[updated.length - 1];
  const prevClose = updated.length >= 2 ? updated[updated.length - 2].close : null;
  const formatted = formatCandleColors(updated.slice(-2), inst.klineData.code, inst.klineData.name);
  const lastCandle = formatted[formatted.length - 1];
  if (lastCandle) ctl.updateKline(lastCandle);
  const volBar = formatVolumeBars([last], { prevClose })[0];
  if (volBar) ctl.updateVolume(volBar);
  for (let i = 0; i < MA_PERIODS.length; i++) {
    const n = MA_PERIODS[i];
    const maSeries = calcMA(updated, n);
    if (maSeries.length) ctl.updateMA(n, maSeries[maSeries.length - 1]);
  }
}

export function applyLiveQuoteToIntradayChart(ctl, inst, quote, now = new Date(), tradingDates = []) {
  if (!inst || !ctl || !inst.intradayData) return false;
  const code = inst.code || quote.code;
  const isFuture = isFutureCode(code);
  if (!isLiveTradeDate(inst.selectedTradeDate, code, now, tradingDates)) return false;
  const updated = applyLiveQuoteToIntraday(inst.intradayData.items, quote, now, isFuture, tradingDates);
  if (updated === inst.intradayData.items) return false;
  inst.intradayData = { ...inst.intradayData, items: updated };
  if (typeof ctl.updatePoint === 'function' && updated.length > 0) {
    ctl.updatePoint(updated[updated.length - 1]);
  } else {
    ctl.setData(updated);
  }
  return true;
}

export function formatKlineStatus(inst) {
  if (!inst) return '';
  const parts = [];
  if (inst.loading) parts.push('图表加载中...');
  if (inst.error) parts.push('错误: ' + inst.error);
  if (inst.klineData && !inst.loading && !inst.error) {
    const label = PERIOD_LABELS[inst.period] || inst.period;
    parts.push(`${label} · ${inst.klineData.items.length} 根`);
    const isStale = Boolean(inst.klineData.stale || inst.klineData.cacheSource === 'stale');
    const cacheAge = formatCacheAge(inst.klineData.generatedAt, isStale);
    if (cacheAge) parts.push(cacheAge);
    const gap = Array.isArray(inst.klineGap) ? inst.klineGap : [];
    if (gap.length) {
      parts.push(`缺 ${gap.slice(0, 3).join('、')}${gap.length > 3 ? ` 等 ${gap.length} 天` : ''}`);
    }
  }
  return parts.join(' · ');
}

export function formatIntradayStatus(inst) {
  if (!inst) return '';
  const parts = [];
  if (inst.intradayLoading) parts.push('分时加载中...');
  if (inst.intradayError) parts.push('分时错误: ' + inst.intradayError);
  const isStale = Boolean(
    inst.intradayData && (inst.intradayData.stale || inst.intradayData.upstreamStale || inst.intradayData.cacheSource === 'stale')
  );
  if (inst.intradayData && Array.isArray(inst.intradayData.items) && inst.intradayData.items.length) {
    const items = inst.intradayData.items;
    const last = items[items.length - 1];
    const summary = [`${inst.selectedTradeDate || ''} · ${items.length} 点`];
    if (last && Number.isFinite(last.avgPrice) && last.avgPrice > 0) {
      summary.push(`均价 ${last.avgPrice.toFixed(2)}`);
    }
    if (last && Number.isFinite(last.percent)) {
      const sign = last.percent > 0 ? '+' : '';
      summary.push(`${sign}${last.percent.toFixed(2)}%`);
    }
    const label = intradaySourceLabel(inst.intradayData.source);
    if (label) summary.push(`(${label})`);
    const cacheAge = formatCacheAge(inst.intradayData.generatedAt, isStale);
    if (cacheAge) summary.push(cacheAge);
    parts.push(summary.join(' · '));
  } else if (!inst.intradayLoading && !inst.intradayError) {
    const cacheAge = formatCacheAge(inst.intradayData && inst.intradayData.generatedAt, isStale);
    const staleSuffix = cacheAge ? ` ${cacheAge}` : '';
    parts.push(inst.selectedTradeDate ? `${inst.selectedTradeDate} · 暂无分时${staleSuffix}` : `点击右侧日K查看分时${staleSuffix}`);
  }
  return parts.join(' · ');
}

export class ChartRowManager {
  constructor(options = {}) {
    this.prefix = options.prefix || '';
    this.hasIntraday = options.hasIntraday !== false;
    this.klineHeight = options.klineHeight || (this.hasIntraday ? 360 : 320);
    this.intradayHeight = options.intradayHeight || 360;
    this.getTheme = options.getTheme || (() => 'warm');
    this.getChartInstances = options.getChartInstances;
    this.isExpanded = options.isExpanded || (() => false);
    this.resolveTradeDate = options.resolveTradeDate || ((code, data) => getLastKlineDate(data.items));
    this.isLatestKlineDate = options.isLatestKlineDate || ((inst, date) => !date || (inst && inst.klineData && getLastKlineDate(inst.klineData.items) === date));
    this.onStateChange = options.onStateChange || (() => {});
    this.onIntradayLoaded = options.onIntradayLoaded || (() => {});
    this.onKlineStateChange = options.onKlineStateChange || ((code) => {
      const host = document.getElementById(`${this.prefix}chart-host-${code}`);
      const row = host?.closest('tr');
      for (const tab of row?.querySelectorAll('[data-period]') || []) {
        const active = tab.dataset.period === this.getInst(code)?.period;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-pressed', String(active));
      }
      this.updateKlineStatus(code);
    });
    this.onKlineBarClick = options.onKlineBarClick || null;
    this.getQuote = options.getQuote || null;
    this.getTradingDates = options.getTradingDates || (() => []);
    this.canRefreshKline = options.canRefreshKline || (() => true);

    this.klineCtlMap = new Map();
    this.intradayCtlMap = new Map();
    this.minuteRefreshTimers = new Map();
    this.gapReloadAt = new Map();
  }

  // Records the daily bars missing before the newest one and, at most once
  // per code per GAP_RELOAD_INTERVAL_MS, asks the server for a forced reload:
  // the hole usually means one upstream lagged, and force makes the server
  // try the next one.
  checkKlineGap(code, inst) {
    inst.klineGap = detectKlineGap(code, inst.klineData, inst.period, this.getTradingDates());
    if (!inst.klineGap.length || inst.klineData?.coverage?.requiredDate) return;
    const nowMs = Date.now();
    if (nowMs - (this.gapReloadAt.get(code) || 0) < GAP_RELOAD_INTERVAL_MS) return;
    this.gapReloadAt.set(code, nowMs);
    setTimeout(() => {
      if (this.isExpanded(code) && this.getInst(code) === inst && !inst.loading) {
        void this.loadKline(code, { force: true, reloadIntraday: false });
      }
    }, 0);
  }

  getInst(code) {
    const instances = typeof this.getChartInstances === 'function' ? this.getChartInstances() : null;
    return instances ? instances.get(code) : null;
  }

  setInst(code, inst) {
    const instances = typeof this.getChartInstances === 'function' ? this.getChartInstances() : null;
    if (instances) instances.set(code, inst);
  }

  updateKlineStatus(code) {
    const inst = this.getInst(code);
    const el = document.getElementById(`${this.prefix}chart-status-${code}`);
    if (!el || !inst) return;
    el.textContent = formatKlineStatus(inst);
    el.className = 'chart-status' + (inst.error ? ' has-error' : '');
  }

  updateIntradayStatus(code) {
    if (!this.hasIntraday) return;
    const inst = this.getInst(code);
    const el = document.getElementById(`${this.prefix}intraday-status-${code}`);
    if (!el || !inst) return;
    el.textContent = formatIntradayStatus(inst);
    el.className = 'chart-status' + (inst.intradayError ? ' has-error' : '');
  }

  mountKlineChart(code) {
    if (this.klineCtlMap.has(code)) return;
    const host = document.getElementById(`${this.prefix}chart-host-${code}`);
    if (!host) return;
    const inst = this.getInst(code);
    try {
      const ctl = createKlineChart(host, {
        theme: this.getTheme(),
        height: this.klineHeight,
        period: inst ? inst.period : DEFAULT_PERIOD
      });
      if (this.hasIntraday && typeof ctl.subscribeBarClick === 'function') {
        ctl.subscribeBarClick((time) => {
          this.handleKlineBarClick(code, time);
        });
      }
      if (typeof ctl.subscribeVisibleRange === 'function') {
        ctl.subscribeVisibleRange((range) => {
          const currentInst = this.getInst(code);
          if (currentInst && range) {
            currentInst._visibleRange = range;
          }
        });
      }
      this.klineCtlMap.set(code, ctl);
      if (inst && inst.klineData) {
        applyKlineDataToChart(ctl, inst, inst.klineData);
        this.updateKlineStatus(code);
      }
    } catch (e) {
      if (inst) inst.error = e.message || String(e);
      this.updateKlineStatus(code);
    }
  }

  mountIntradayChart(code) {
    if (!this.hasIntraday || this.intradayCtlMap.has(code)) return;
    const host = document.getElementById(`${this.prefix}intraday-chart-host-${code}`);
    if (!host) return;
    try {
      const strategy = resolveSessionStrategy(code);
      const ctl = createIntradayChart(host, {
        getDaySessionRanges: strategy === hkStockStrategy
          ? date => strategy.getIntradaySessionRanges(undefined, code, date) : undefined,
        theme: this.getTheme(),
        height: this.intradayHeight,
        isAStock: A_SHARE_RE.test(code),
        isFuture: isFutureCode(code)
      });
      this.intradayCtlMap.set(code, ctl);
      const inst = this.getInst(code);
      if (inst && inst.intradayData) {
        applyIntradayDataToChart(ctl, inst, inst.intradayData);
        this.updateIntradayStatus(code);
      }
    } catch (e) {
      const inst = this.getInst(code);
      if (inst) inst.intradayError = e.message || String(e);
      this.updateIntradayStatus(code);
    }
  }

  mountCharts(code) {
    this.mountKlineChart(code);
    if (this.hasIntraday) this.mountIntradayChart(code);
  }

  destroyCharts(code, { abort = true } = {}) {
    this.stopMinuteRefresh(code);
    if (abort) {
      const inst = this.getInst(code);
      if (inst) {
        inst.klineScope?.cancel();
        inst.intradayScope?.cancel();
        if (inst.abort) {
          try { inst.abort.abort(); } catch { /* ignore */ }
          inst.abort = null;
        }
        if (inst.intradayAbort) {
          try { inst.intradayAbort.abort(); } catch { /* ignore */ }
          inst.intradayAbort = null;
        }
        inst.klineRefreshing = false;
      }
    }
    const klineCtl = this.klineCtlMap.get(code);
    if (klineCtl) {
      try { klineCtl.destroy(); } catch { /* ignore */ }
      this.klineCtlMap.delete(code);
    }
    const intradayCtl = this.intradayCtlMap.get(code);
    if (intradayCtl) {
      try { intradayCtl.destroy(); } catch { /* ignore */ }
      this.intradayCtlMap.delete(code);
    }
  }

  destroyAll() {
    for (const code of new Set([...this.klineCtlMap.keys(), ...this.intradayCtlMap.keys(), ...this.minuteRefreshTimers.keys(), ...(this.getChartInstances?.()?.keys() || [])])) {
      this.destroyCharts(code);
    }
  }

  rememberRanges(code) {
    const inst = this.getInst(code);
    if (!inst) return;
    // Only the kline chart restores a remembered range; the intraday chart
    // is edge-pinned and always refits, so its range is not remembered.
    rememberRange(inst, this.klineCtlMap.get(code), '_visibleRange');
  }

  // 先合并报价再一次性绘制，避免后台重验用只到昨日的历史数据把视口退回昨日。
  applyKlineSnapshot(code, inst, data, now = new Date()) {
    const quote = this.getQuote?.(code);
    let items = data.items;
    if (quote && Number(quote.price) > 0) {
      const dated = quote.tradingDay || quote.date || quote.quoteDate
        ? quote : { ...quote, date: resolveLiveFallbackDate(code, inst, this.getTradingDates()) };
      items = applyLiveQuoteToKline(items, dated, inst.period, code, now);
    }
    inst.klineData = items === data.items ? data : { ...data, items };
    this.checkKlineGap(code, inst);
    const ctl = this.klineCtlMap.get(code);
    if (ctl) applyKlineDataToChart(ctl, inst, inst.klineData);
    this.updateKlineStatus(code);
  }

  async loadKline(code, { force = false, now = new Date(), reloadIntraday = true } = {}) {
    const inst = this.getInst(code);
    if (!inst) return;
    if (inst.abort) {
      try { inst.abort.abort(); } catch { /* ignore */ }
    }
    inst.klineScope ||= createRequestScope();
    const token = inst.klineScope.begin();
    inst.abort = token.controller;
    // Task identity: an in-flight response may still complete after this code
    // was collapsed, re-expanded (new inst), switched to another period, or
    // superseded by a newer request on the same inst. Every commit below is
    // guarded so a stale response can never write into the current chart.
    const myAbort = inst.abort;
    const startedPeriod = inst.period;
    const isCurrentTask = () =>
      this.isExpanded(code) &&
      this.getInst(code) === inst &&
      inst.klineScope.isCurrent(token) && inst.abort === myAbort &&
      inst.period === startedPeriod;
    inst.loading = true;
    inst.error = null;
    this.updateKlineStatus(code);
    try {
      const data = await fetchKline(code, {
        period: inst.period,
        sharedCache: true,
        noCache: !!force,
        forceRefresh: !!force,
        signal: inst.abort.signal
      });
      if (!isCurrentTask()) return;
      if (!data) throw new Error('未能获取 K 线数据');
      if (!data.items.length) throw new Error('K 线数据为空');
      const initializeIntraday = this.hasIntraday && !inst.selectedTradeDate && !inst.intradayData && !inst.intradayLoading;
      if ((reloadIntraday || initializeIntraday) && this.hasIntraday && !inst.selectedTradeDate) {
        inst.selectedTradeDate = this.resolveTradeDate(code, data);
      }
      inst.loading = false;
      this.applyKlineSnapshot(code, inst, data, now);
      if ((reloadIntraday || initializeIntraday) && this.hasIntraday) {
        this.loadIntraday(code, inst.selectedTradeDate);
      }
    } catch (e) {
      // A stale task must not clear the new request's loading flag or write
      // an error into state it no longer owns.
      if (!isCurrentTask()) return;
      if (e && e.name !== 'AbortError') {
        inst.error = e.message || String(e);
      }
      inst.loading = false;
      this.updateKlineStatus(code);
    } finally {
      if (isCurrentTask()) {
        // Retry scheduling belongs to the active chart lifecycle, including
        // a failed first load. Stale/closed tasks must never install a timer.
        this.startMinuteRefresh(code);
        this.setInst(code, inst);
        if (reloadIntraday) this.onStateChange(code);
        else this.onKlineStateChange(code);
      }
    }
  }

  async loadIntraday(code, date) {
    if (!this.hasIntraday) return;
    const inst = this.getInst(code);
    if (!inst || !date) return;
    if (inst.intradayAbort) {
      try { inst.intradayAbort.abort(); } catch { /* ignore */ }
    }
    inst.selectedTradeDate = date;
    inst.intradayScope ||= createRequestScope();
    const token = inst.intradayScope.begin();
    inst.intradayAbort = token.controller;
    // Same task-identity guard as loadKline, but keyed on the intraday
    // request (abort controller + requested date) so switching dates or
    // reloading the kline invalidates the older intraday response.
    const myAbort = inst.intradayAbort;
    const isCurrentTask = () =>
      this.isExpanded(code) &&
      this.getInst(code) === inst &&
      inst.intradayScope.isCurrent(token) && inst.intradayAbort === myAbort &&
      inst.selectedTradeDate === date;
    inst.intradayLoading = true;
    inst.intradayError = null;
    this.updateIntradayStatus(code);
    try {
      const data = await fetchIntraday(code, {
        date,
        name: inst.klineData ? inst.klineData.name : code,
        prevClose: getPrevCloseForDate(inst.klineData && inst.klineData.items, date, this.getTradingDates()),
        allowLatestTickSource: this.isLatestKlineDate(inst, date),
        sharedCache: true,
        signal: inst.intradayAbort.signal
      });
      if (!isCurrentTask()) return;
      if (!data) throw new Error('未能获取分时数据');
      inst.intradayData = data;
      inst.intradayLastFetchAt = Date.now();
      inst.intradayLoading = false;
      const ctl = this.intradayCtlMap.get(code);
      if (ctl) {
        applyIntradayDataToChart(ctl, inst, data);
      }
      this.updateIntradayStatus(code);
      try { this.onIntradayLoaded(data,date); } catch { /* optional local analysis cannot break charts */ }
      // The cached intraday source can lag (or truncate) the live quote by up
      // to its cache TTL, and this setData just overwrote whatever live tick
      // was applied earlier. Re-apply the latest quote on top so the chart's
      // last point matches the table/kline immediately instead of staying
      // stale until the next refresh tick. Best-effort: a merge failure must
      // not mark the successful intraday load as errored.
      if (typeof this.getQuote === 'function') {
        const q = this.getQuote(code);
        if (q && Number(q.price) > 0) {
          try {
            inst.code = code;
            applyLiveQuoteToIntradayChart(ctl, inst, q, new Date(), this.getTradingDates());
          } catch (mergeError) {
            if (console && console.warn) console.warn('intraday quote merge failed for', code, mergeError);
          }
        }
      }
    } catch (e) {
      if (!isCurrentTask()) return;
      if (e && e.name !== 'AbortError') {
        inst.intradayError = e.message || String(e);
      }
      inst.intradayLoading = false;
      this.updateIntradayStatus(code);
    } finally {
      if (isCurrentTask()) {
        this.setInst(code, inst);
        this.updateIntradayStatus(code);
      }
    }
  }

  handleKlineBarClick(code, time) {
    if (!this.hasIntraday) return;
    const inst = this.getInst(code);
    if (!inst) return;
    const date = chartTimeToDate(time);
    if (date) inst.manualTradeDate = true;
    if (!date || inst.selectedTradeDate === date) return;
    if (typeof this.onKlineBarClick === 'function') {
      this.onKlineBarClick(code, date);
    } else {
      this.loadIntraday(code, date);
    }
  }

  handlePeriodChange(p, code) {
    if (!isValidPeriod(p)) return;
    const inst = this.getInst(code);
    if (!inst || inst.period === p) return;
    this.stopMinuteRefresh(code);
    inst.period = p;
    inst.klineData = null;
    inst.loading = true;
    inst.error = null;
    inst._visibleRange = null;
    inst.klineRefreshing = false;
    inst.klineLastReloadAt = 0;
    if (inst.abort) {
      try { inst.abort.abort(); } catch { /* ignore */ }
      inst.abort = null;
    }
    const ctl = this.klineCtlMap.get(code);
    if (ctl) {
      ctl.setPeriod?.(p);
      ctl.setKline([]);
      ctl.setVolume([]);
      ctl.clearMA();
    }
    this.onKlineStateChange(code);
    return this.loadKline(code, { reloadIntraday: false });
  }

  stopMinuteRefresh(code) {
    const timer = this.minuteRefreshTimers.get(code);
    if (timer) clearInterval(timer);
    this.minuteRefreshTimers.delete(code);
  }

  startMinuteRefresh(code) {
    if (!isMinutePeriod(this.getInst(code)?.period) || this.minuteRefreshTimers.has(code)) return;
    const timer = setInterval(() => { void this.refreshMinuteKline(code); }, 15000);
    timer.unref?.();
    this.minuteRefreshTimers.set(code, timer);
  }

  async refreshMinuteKline(code, now = new Date(), reloadInterval = 15000) {
    const inst = this.getInst(code);
    if (!inst || !this.isExpanded(code) || !isMinutePeriod(inst.period)) {
      this.stopMinuteRefresh(code);
      return false;
    }
    if (inst.loading || inst.klineRefreshing) return false;
    if (!this.canRefreshKline(code, now)) return false;
    if (inst.klineLastReloadAt && Date.now() - inst.klineLastReloadAt < reloadInterval) return false;
    inst.klineLastReloadAt = Date.now();
    await this.loadKline(code, { force: true, now, reloadIntraday: false });
    return true;
  }

  async refreshPreviewKline(code, now = new Date(), reloadInterval = 30000) {
    const inst = this.getInst(code);
    if (!inst || inst.loading || inst.klineRefreshing || inst.period !== '1d') return false;
    const items = inst.klineData?.items;
    if (!Array.isArray(items) || items.length === 0) return false;
    const last = items[items.length - 1];
    if (!last || !last.preview) return false;

    const clockDate = typeof now === 'string' ? new Date(now) : (now instanceof Date ? now : new Date());
    const clockParts = getBeijingClockParts(clockDate);
    const clockMinutes = clockParts.hour * 60 + clockParts.minute;
    if (clockMinutes < 9 * 60 + 30) return false;

    if (inst.klineLastReloadAt && (Date.now() - inst.klineLastReloadAt < reloadInterval)) {
      return false;
    }

    inst.klineLastReloadAt = Date.now();
    inst.klineRefreshing = true;
    try {
      await this.loadKline(code, { force: true, now, reloadIntraday: false });
      return true;
    } finally {
      inst.klineRefreshing = false;
    }
  }

  applyLiveTick(code, quoteOrPrice, now = new Date()) {
    const ctl = this.klineCtlMap.get(code);
    const inst = this.getInst(code);
    if (!ctl || !inst) return;
    const fallbackDate = resolveLiveFallbackDate(code, inst, this.getTradingDates());
    const quoteWithDate = (quoteOrPrice && typeof quoteOrPrice === 'object' && !quoteOrPrice.tradingDay && !quoteOrPrice.date && !quoteOrPrice.quoteDate)
      ? { ...quoteOrPrice, date: fallbackDate }
      : quoteOrPrice;
    const before = inst.klineData && inst.klineData.items;
    applyLiveTickToKlineChart(ctl, inst, quoteWithDate, now);
    if (inst.klineData && inst.klineData.items !== before) this.checkKlineGap(code, inst);
    this.updateKlineStatus(code);
  }

  applyLiveQuoteToIntraday(code, quote, now = new Date()) {
    if (!this.hasIntraday) return false;
    const ctl = this.intradayCtlMap.get(code);
    const inst = this.getInst(code);
    if (!ctl || !inst) return false;
    inst.code = code;
    const applied = applyLiveQuoteToIntradayChart(ctl, inst, quote, now, this.getTradingDates());
    if (applied) this.updateIntradayStatus(code);
    return applied;
  }
}
