import {
  rememberRange,
  restoreRangeOrFit,
  createChartState,
  applyLiveTickToKlineChart,
  formatKlineStatus,
  formatIntradayStatus,
  getPrevCloseForDate,
  detectKlineGap,
  ChartRowManager
} from '../src/js/controllers/chartRowController.js';
import { intradaySourceLabel } from '../src/js/format.js';
import { parseEastmoneyKline } from '../src/js/kline.js';
import { findMissingTradingDates } from '../src/js/tradeCalendar.js';

// /api/cache/kline answer carrying what the server parsed from an Eastmoney body.
const serverKlineBody = (raw) => ({ ok: true, data: parseEastmoneyKline(raw) });

QUnit.module('chartRowController.helpers', () => {
  QUnit.test('createChartState initializes default structure', (t) => {
    const s = createChartState('1d');
    t.equal(s.period, '1d');
    t.equal(s.loading, true);
    t.equal(s.error, null);
    t.equal(s.klineData, null);
    t.equal(s.selectedTradeDate, '');
    t.equal(s.intradayData, null);
  });

  QUnit.test('rememberRange and restoreRangeOrFit manage visible range', (t) => {
    const inst = { _visibleRange: null };
    const savedRange = { from: 10, to: 20 };
    let fitCalled = false;
    let setRangeCalledWith = null;

    const mockCtl = {
      getVisibleRange: () => savedRange,
      setVisibleRange: (r) => { setRangeCalledWith = r; return true; },
      fitContent: () => { fitCalled = true; }
    };

    rememberRange(inst, mockCtl, '_visibleRange');
    t.deepEqual(inst._visibleRange, { from: 10, to: 20 });

    restoreRangeOrFit(mockCtl, inst._visibleRange);
    t.deepEqual(setRangeCalledWith, { from: 10, to: 20 });
    t.notOk(fitCalled);

    restoreRangeOrFit(mockCtl, null);
    t.ok(fitCalled);
  });

  QUnit.test('formatKlineStatus and formatIntradayStatus produce human-readable strings', (t) => {
    const klineInst = {
      loading: false,
      error: null,
      period: '1d',
      klineData: { items: [1, 2, 3] }
    };
    t.equal(formatKlineStatus(klineInst), '日K · 3 根');

    const intradayInst = {
      intradayLoading: false,
      intradayError: null,
      selectedTradeDate: '2026-06-05',
      intradayData: {
        source: 'aktools-stock_intraday_em',
        items: [
          { time: '09:30', price: 10, avgPrice: 10, percent: 1.5 }
        ]
      }
    };
    const s = formatIntradayStatus(intradayInst);
    t.ok(s.includes('2026-06-05'));
    t.ok(s.includes('1 点'));
    t.ok(s.includes('+1.50%'));
    t.ok(s.includes('AKTools成交'));
  });

  QUnit.test('intradaySourceLabel maps sources to readable non-misleading labels', (t) => {
    t.equal(intradaySourceLabel('aktools-stock_intraday_em'), 'AKTools成交');
    t.equal(intradaySourceLabel('aktools-stock_zh_a_hist_min_em'), 'AKTools分钟');
    t.equal(intradaySourceLabel('eastmoney-trends2'), '东财分时');
    t.equal(intradaySourceLabel('eastmoney-kline-1m'), '分时(1分K)');
    t.equal(intradaySourceLabel('eastmoney-kline-1m-cache'), '分时缓存(1分K)');
    t.equal(intradaySourceLabel('custom'), 'custom');
    t.equal(intradaySourceLabel(''), '');
  });

  QUnit.test('applyLiveTickToKlineChart updates live bar and MAs', (t) => {
    let updatedKline = null;
    let updatedMA = null;
    const mockCtl = {
      updateKline: (b) => { updatedKline = b; },
      updateVolume: () => {},
      updateMA: (n, val) => { updatedMA = { n, val }; }
    };
    const inst = {
      period: '1d',
      klineData: {
        code: 'sh600519',
        name: '贵州茅台',
        items: [
          { time: '2026-06-01', open: 100, high: 105, low: 99, close: 100, volume: 1000 },
          { time: '2026-06-02', open: 100, high: 105, low: 99, close: 100, volume: 1000 },
          { time: '2026-06-03', open: 100, high: 105, low: 99, close: 100, volume: 1000 },
          { time: '2026-06-04', open: 100, high: 105, low: 99, close: 100, volume: 1000 },
          { time: '2026-06-05', open: 100, high: 105, low: 99, close: 102, volume: 1000 }
        ]
      }
    };

    applyLiveTickToKlineChart(mockCtl, inst, { price: 108, volume: 1200, amount: 200000 });
    t.ok(updatedKline);
    t.ok(updatedMA);
    t.equal(inst.klineData.items[4].close, 108);
    t.equal(inst.klineData.items[4].high, 108);
  });
});

QUnit.module('ChartRowManager', () => {
  QUnit.test('initializes and manages instance states', (t) => {
    const instances = new Map();
    const mgr = new ChartRowManager({
      prefix: 'test-',
      hasIntraday: true,
      getChartInstances: () => instances,
      isExpanded: (code) => instances.has(code)
    });

    const inst = createChartState('1d');
    instances.set('sh600519', inst);

    t.equal(mgr.getInst('sh600519'), inst);
    t.equal(mgr.isExpanded('sh600519'), true);
    t.equal(mgr.isExpanded('sh600000'), false);
  });

  QUnit.test('destroyCharts aborts in-flight kline and intraday requests and cleans up ctls', (t) => {
    const instances = new Map();
    const mgr = new ChartRowManager({
      prefix: 'test-',
      hasIntraday: true,
      getChartInstances: () => instances,
      isExpanded: (code) => instances.has(code)
    });

    let klineAborted = false;
    let intradayAborted = false;
    let klineDestroyed = false;
    let intradayDestroyed = false;

    const inst = createChartState('1d');
    inst.abort = {
      abort: () => { klineAborted = true; }
    };
    inst.intradayAbort = {
      abort: () => { intradayAborted = true; }
    };
    instances.set('sh600519', inst);

    mgr.klineCtlMap.set('sh600519', {
      destroy: () => { klineDestroyed = true; }
    });
    mgr.intradayCtlMap.set('sh600519', {
      destroy: () => { intradayDestroyed = true; }
    });

    mgr.destroyCharts('sh600519');

    t.ok(klineAborted, 'inst.abort.abort() was called');
    t.ok(intradayAborted, 'inst.intradayAbort.abort() was called');
    t.equal(inst.abort, null, 'inst.abort cleared');
    t.equal(inst.intradayAbort, null, 'inst.intradayAbort cleared');
    t.ok(klineDestroyed, 'klineCtl destroyed');
    t.ok(intradayDestroyed, 'intradayCtl destroyed');
    t.notOk(mgr.klineCtlMap.has('sh600519'), 'klineCtl deleted from map');
    t.notOk(mgr.intradayCtlMap.has('sh600519'), 'intradayCtl deleted from map');
  });

  QUnit.test('destroyCharts with { abort: false } cleans up ctls without aborting in-flight requests', (t) => {
    const instances = new Map();
    const mgr = new ChartRowManager({
      prefix: 'test-',
      hasIntraday: true,
      getChartInstances: () => instances,
      isExpanded: (code) => instances.has(code)
    });

    let klineAborted = false;
    let intradayAborted = false;
    let klineDestroyed = false;

    const inst = createChartState('1d');
    inst.abort = {
      abort: () => { klineAborted = true; }
    };
    inst.intradayAbort = {
      abort: () => { intradayAborted = true; }
    };
    instances.set('sh600519', inst);

    mgr.klineCtlMap.set('sh600519', {
      destroy: () => { klineDestroyed = true; }
    });

    mgr.destroyCharts('sh600519', { abort: false });

    t.notOk(klineAborted, 'inst.abort was NOT aborted');
    t.notOk(intradayAborted, 'inst.intradayAbort was NOT aborted');
    t.ok(inst.abort !== null, 'inst.abort retained');
    t.ok(inst.intradayAbort !== null, 'inst.intradayAbort retained');
    t.ok(klineDestroyed, 'klineCtl destroyed for remount');
  });

  QUnit.test('getPrevCloseForDate accurately finds prior day close across daily and minute bars', (t) => {
    // Daily bars
    const daily = [
      { time: '2026-06-01', close: 100, settle: 101 },
      { time: '2026-06-02', close: 105, settle: 106 },
      { time: '2026-06-03', close: 110, settle: 111 }
    ];
    t.equal(getPrevCloseForDate(daily, '2026-06-03'), 106, 'finds prior day settle for 2026-06-03');
    t.equal(getPrevCloseForDate(daily, '2026-06-02'), 101, 'finds prior day settle for 2026-06-02');
    t.equal(getPrevCloseForDate(daily, '2026-06-01'), null, 'first day has no prior bar in range');

    // Minute bars spanning two days
    const minutes = [
      { time: '2026-06-01 14:59', close: 99 },
      { time: '2026-06-01 15:00', close: 100 },
      { time: '2026-06-02 09:30', close: 101 },
      { time: '2026-06-02 09:35', close: 102 }
    ];
    // When querying for 2026-06-02, should find 2026-06-01 15:00 close (100), NOT 09:30 close
    t.equal(getPrevCloseForDate(minutes, '2026-06-02'), 100, 'finds end of prior day close for minute bars');
  });

  QUnit.test('getPrevCloseForDate refuses a close from two trading days back', (t) => {
    const dates = ['2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09'];
    const daily = [
      { time: '2026-09-03', close: 10 },
      { time: '2026-09-04', close: 11 },
      { time: '2026-09-08', close: 12 }
    ];
    t.equal(getPrevCloseForDate(daily, '2026-09-08', dates), null, '09-07 is missing: 09-04 close is not the base');
    t.equal(getPrevCloseForDate(daily, '2026-09-09', dates), 12);
    t.equal(getPrevCloseForDate(daily, '2026-09-07', dates), 11, 'weekend between bars is not a gap');
    t.equal(getPrevCloseForDate(daily, '2026-09-08'), 11, 'without a calendar the old answer stands');
  });

  QUnit.test('findMissingTradingDates needs a calendar covering the range', (t) => {
    const dates = ['2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09'];
    t.deepEqual(findMissingTradingDates('2026-09-04', '2026-09-09', dates), ['2026-09-07', '2026-09-08']);
    t.deepEqual(findMissingTradingDates('2026-09-04', '2026-09-07', dates), [], 'adjacent trading days');
    t.deepEqual(findMissingTradingDates('2026-09-04', '2026-09-09', []), [], 'no calendar, no guess');
    t.deepEqual(findMissingTradingDates('2026-08-01', '2026-09-09', dates), [], 'range outside the calendar');
    t.deepEqual(findMissingTradingDates('2026-09-09', '2026-09-04', dates), []);
  });

  QUnit.test('detectKlineGap flags a hole the server could not check', (t) => {
    const dates = ['2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09'];
    const items = [{ time: '2026-09-04', close: 11 }, { time: '2026-09-09', close: 12, preview: true }];
    t.deepEqual(detectKlineGap('sh600000', { items }, '1d', dates), ['2026-09-07', '2026-09-08']);
    t.deepEqual(detectKlineGap('sh600000', { items }, '1w', dates), [], 'daily only');
    t.deepEqual(detectKlineGap('hk00700', { items }, '1d', dates), [], 'A-share calendar only');
    t.deepEqual(detectKlineGap('sh600000', { items, coverage: { requiredDate: '2026-09-08', lastBarDate: '2026-09-04', gap: true } }, '1d', dates),
      ['2026-09-08'], 'a server-checked missing day is displayed without assuming a suspension');
  });

  QUnit.test('formatKlineStatus shows stale data and missing days', (t) => {
    const inst = { loading: false, error: null, period: '1d',
      klineData: { items: [1, 2], stale: true, generatedAt: 0 }, klineGap: ['2026-09-07'] };
    t.equal(formatKlineStatus(inst), '日K · 2 根 · (过期缓存 · 数据时间未知) · 缺 2026-09-07');
    inst.klineData = { items: [1, 2] };
    inst.klineGap = ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04'];
    t.equal(formatKlineStatus(inst), '日K · 2 根 · 缺 2026-09-01、2026-09-02、2026-09-03 等 4 天');
  });

  QUnit.test('a missing daily bar triggers one forced server reload per minute', async (t) => {
    const originalFetch = globalThis.fetch;
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return { ok: true, json: async () => ({ ok: true, generatedAt: Date.now(), data: { code: 'sh600777', items: [
        { time: '2026-09-04', open: 10, high: 11, low: 9, close: 10 }
      ] } }) };
    };
    const dates = ['2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09'];
    const inst = createChartState('1d');
    const instances = new Map([['sh600777', inst]]);
    const mgr = new ChartRowManager({ hasIntraday: false, getChartInstances: () => instances, isExpanded: () => true,
      getTradingDates: () => dates,
      getQuote: () => ({ code: 'sh600777', price: 10.5, open: 10.2, date: '2026-09-09' }) });
    try {
      await mgr.loadKline('sh600777', { now: new Date('2026-09-09T02:00:00Z') });
      t.deepEqual(inst.klineGap, ['2026-09-07', '2026-09-08'], 'live bar appended after a two-day hole');
      await new Promise((resolve) => setTimeout(resolve, 20));
      t.equal(urls.length, 2, 'one forced reload');
      t.true(urls[1].includes('force=1'));
      mgr.checkKlineGap('sh600777', inst);
      await new Promise((resolve) => setTimeout(resolve, 20));
      t.equal(urls.length, 2, 'throttled within a minute');
      mgr.gapReloadAt.clear();
      inst.klineData.coverage = { requiredDate: '2026-09-08', gap: true };
      mgr.checkKlineGap('sh600777', inst);
      t.deepEqual(inst.klineGap, ['2026-09-08'], 'display the server-checked gap');
      await new Promise((resolve) => setTimeout(resolve, 20));
      t.equal(urls.length, 2, 'do not force another reload for a server-checked gap');
    } finally {
      mgr.destroyAll();
      globalThis.fetch = originalFetch;
    }
  });

  QUnit.test('handlePeriodChange preserves intraday state and pending request', async (t) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: { items: [] } }) });
    const instances = new Map();
    const mgr = new ChartRowManager({
      prefix: 'test-',
      hasIntraday: true,
      getChartInstances: () => instances,
      isExpanded: () => true
    });

    let intradayAborted = false;
    let klineAborted = false;

    const inst = createChartState('1d');
    inst.selectedTradeDate = '2026-06-05';
    inst.manualTradeDate = true;
    inst.intradayData = { items: [1] };
    const intradayData = inst.intradayData;
    inst.intradayAbort = {
      abort: () => { intradayAborted = true; }
    };
    inst.abort = {
      abort: () => { klineAborted = true; }
    };
    instances.set('sh600519', inst);

    // Change period from '1d' to '5m'
    mgr.handlePeriodChange('5m', 'sh600519');

    t.equal(inst.period, '5m', 'period updated');
    t.equal(inst.selectedTradeDate, '2026-06-05', 'historical date preserved');
    t.strictEqual(inst.intradayData, intradayData, 'data identity preserved');
    t.ok(inst.manualTradeDate, 'manual selection preserved');
    t.notOk(intradayAborted, 'pending intraday request continues');
    t.ok(inst.intradayAbort, 'request identity preserved');
    t.ok(klineAborted, 'pending kline abort called');
    mgr.destroyAll();
    await new Promise(resolve => setTimeout(resolve, 0));
    globalThis.fetch = originalFetch;
  });

  QUnit.test('refreshPreviewKline guards: period, preview state, clock time, and in-flight flags', async (t) => {
    const instances = new Map();
    const mgr = new ChartRowManager({
      prefix: 'test-',
      hasIntraday: false,
      getChartInstances: () => instances,
      isExpanded: () => true
    });

    // 1. Non-existent code
    t.equal(await mgr.refreshPreviewKline('sh600519'), false, 'returns false for unmounted code');

    const inst = createChartState('1d');
    inst.loading = false;
    inst.klineData = {
      code: 'sh600519',
      items: [
        { time: '2026-09-19', open: 20.5, high: 20.5, low: 20.5, close: 20.5, volume: 0, preview: true }
      ]
    };
    instances.set('sh600519', inst);

    // 2. Loading is true
    inst.loading = true;
    t.equal(await mgr.refreshPreviewKline('sh600519'), false, 'returns false when loading is true');
    inst.loading = false;

    // 3. klineRefreshing is true
    inst.klineRefreshing = true;
    t.equal(await mgr.refreshPreviewKline('sh600519'), false, 'returns false when klineRefreshing is true');
    inst.klineRefreshing = false;

    // 4. Period is not 1d
    inst.period = '5m';
    t.equal(await mgr.refreshPreviewKline('sh600519'), false, 'returns false when period is not 1d');
    inst.period = '1d';

    // 5. Last bar is not preview
    delete inst.klineData.items[0].preview;
    t.equal(await mgr.refreshPreviewKline('sh600519'), false, 'returns false when last bar is not preview');
    inst.klineData.items[0].preview = true;

    // 6. Clock time is before 09:30 Beijing time (e.g. 09:20)
    const preMarketTime = new Date('2026-09-19T09:20:00+08:00');
    t.equal(await mgr.refreshPreviewKline('sh600519', preMarketTime), false, 'returns false before 09:30');

    // 7. Clock time 09:29:59
    const preOpenTime = new Date('2026-09-19T09:29:59+08:00');
    t.equal(await mgr.refreshPreviewKline('sh600519', preOpenTime), false, 'returns false at 09:29:59');
  });

  QUnit.test('refreshPreviewKline executes force reload, throttles within interval, and converges preview bar', async (t) => {
    const originalFetch = globalThis.fetch;
    let fetchCalledWithForce = false;

    // Mock network daily Kline returning authoritative today bar (open=20.5, low=19.0, high=21.3, volume=900000)
    globalThis.fetch = async () => {
      fetchCalledWithForce = true;
      return {
        ok: true,
        json: async () => serverKlineBody({
          rc: 0,
          data: {
            code: '600519',
            market: 1,
            name: '贵州茅台',
            klines: [
              '2026-09-18,100.0,101.0,102.0,99.0,50000,5000000,0.0,0.0',
              '2026-09-19,20.50,19.50,21.30,19.00,900000,18000000,0.0,0.0'
            ]
          }
        })
      };
    };

    try {
      const instances = new Map();
      const mgr = new ChartRowManager({
        prefix: 'test-',
        hasIntraday: false,
        getChartInstances: () => instances,
        isExpanded: () => true
      });

      const inst = createChartState('1d');
      inst.loading = false;
      // Start with collapsed Eastmoney preview bar from auction
      inst.klineData = {
        code: 'sh600519',
        name: '贵州茅台',
        items: [
          { time: '2026-09-18', open: 100, high: 102, low: 99, close: 101, volume: 50000 },
          { time: '2026-09-19', open: 20.5, high: 20.5, low: 20.5, close: 20.5, volume: 0, preview: true }
        ]
      };
      instances.set('sh600519', inst);

      const marketTime1030 = new Date('2026-09-19T10:30:00+08:00');
      const reloaded = await mgr.refreshPreviewKline('sh600519', marketTime1030);

      t.equal(reloaded, true, 'refreshPreviewKline returned true on successful force reload');
      t.equal(fetchCalledWithForce, true, 'fetch was called to reload kline');
      t.equal(inst.klineRefreshing, false, 'klineRefreshing flag cleared after completion');
      t.ok(inst.klineLastReloadAt > 0, 'klineLastReloadAt recorded timestamp');

      // Check that the last bar converged: preview flag removed, authoritative open/low/high/volume present
      const last = inst.klineData.items[inst.klineData.items.length - 1];
      t.equal(last.preview, undefined, 'preview flag cleared');
      t.equal(last.open, 20.5, 'authoritative open=20.50 preserved');
      t.equal(last.low, 19.0, 'authoritative low=19.00 preserved');
      t.equal(last.high, 21.3, 'authoritative high=21.30 preserved');
      t.equal(last.volume, 900000, 'authoritative volume=900000 restored');

      // Throttle check: subsequent call within 30s is rejected
      const throttled = await mgr.refreshPreviewKline('sh600519', marketTime1030);
      t.equal(throttled, false, 'throttled within reload interval');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  QUnit.test('refreshPreviewKline with active quote: official network reload merges with Eastmoney fallback quote without re-collapsing', async (t) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => serverKlineBody({
        rc: 0,
        data: {
          code: '600519',
          market: 1,
          name: '贵州茅台',
          klines: [
            '2026-09-18,100.0,101.0,102.0,99.0,50000,5000000,0.0,0.0',
            '2026-09-19,1462.00,1461.50,1471.00,1449.00,900000,18000000,0.0,0.0'
          ]
        }
      })
    });

    try {
      const instances = new Map();
      // Eastmoney fallback quote: price, open, high, low, volume in place, NO timestamp fields
      const eastmoneyQuote = {
        code: 'sh600519',
        price: 1461.50,
        open: 1462.00,
        high: 1471.00,
        low: 1449.00,
        volume: 900000
      };

      const mgr = new ChartRowManager({
        prefix: 'test-',
        hasIntraday: false,
        getChartInstances: () => instances,
        getQuote: () => eastmoneyQuote,
        isExpanded: () => true
      });

      const inst = createChartState('1d');
      inst.loading = false;
      // Collapsed preview bar before reload
      inst.klineData = {
        code: 'sh600519',
        name: '贵州茅台',
        items: [
          { time: '2026-09-18', open: 100, high: 102, low: 99, close: 101, volume: 50000 },
          { time: '2026-09-19', open: 1462, high: 1462, low: 1462, close: 1462, volume: 0, preview: true }
        ]
      };
      instances.set('sh600519', inst);

      const marketTime1030 = new Date('2026-09-19T10:30:00+08:00');
      const reloaded = await mgr.refreshPreviewKline('sh600519', marketTime1030);

      t.equal(reloaded, true, 'refreshPreviewKline succeeded');
      const last = inst.klineData.items[inst.klineData.items.length - 1];
      t.equal(last.preview, undefined, 'preview flag cleared');
      t.equal(last.open, 1462, 'authoritative open=1462 preserved without collapsing');
      t.equal(last.close, 1461.5, 'close updated to latest quote price 1461.50');
      t.equal(last.high, 1471, 'authoritative high=1471 preserved');
      t.equal(last.low, 1449, 'authoritative low=1449 preserved');
      t.equal(last.volume, 900000, 'authoritative volume=900000 preserved');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});


QUnit.test('港股分时保留实际分钟、按历史半日或全日留白，不套用内地时间轴', t => {
  const host = document.createElement('div');
  host.id = 'intraday-chart-host-hk00700';
  document.body.appendChild(host);
  const mgr = new ChartRowManager({ hasIntraday: true, getChartInstances: () => new Map() });
  try {
    mgr.mountIntradayChart('hk00700');
    const ctl = mgr.intradayCtlMap.get('hk00700');
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
    const morning = range(570, 720);
    const normal = [...morning, ...range(781, 960)];
    for (const [date, minutes, expectedSlots] of [
      ['2026-12-24', morning, 151], ['2026-12-24', morning.filter(m => m !== 705), 151],
      ['2026-12-22', range(570, 705), 331], ['2026-12-22', normal.filter(m => m <= 904), 331],
      ['2026-12-22', normal.filter(m => m <= 905), 331], ['2026-12-22', normal, 331],
      ['2026-12-22', [...morning, 780, 781], 332]
    ]) {
      const midnight = Date.parse(date + 'T00:00:00Z') / 1000; // encoded Beijing chart seconds
      const items = minutes.map(m => ({ time: midnight + m * 60, close: 100 + m / 100, volume: m, preClose: 100 }));
      ctl.setData(items);
      t.equal(ctl._getDisplayTimes().length, expectedSlots, date + ' full session grid');
      t.deepEqual(ctl._getDisplayVolumeData().filter(p => Number.isFinite(p.value)).map(p => [p.time, p.value]),
        items.map(p => [p.time, p.volume]), date + ' every and only actual minute');
    }
  } finally {
    mgr.intradayCtlMap.get('hk00700')?.destroy();
    host.remove();
  }
});
