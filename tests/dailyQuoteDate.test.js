import { parseTencent } from '../src/js/parser.js';
import { fetchQuotes } from '../src/js/api.js';
import { applyLiveQuoteToKline } from '../src/js/kline.js';
import { parseBeijingDateTimeToChartSeconds } from '../src/js/time.js';
import { ChartRowManager, createChartState, applyLiveTickToKlineChart } from '../src/js/controllers/chartRowController.js';
import { createMonitorController } from '../src/js/controllers/monitorController.js';

QUnit.module('Live daily bar belongs to its quote trading date', hooks => {
  const codes = ['sh600519', 'hk00700', 'usAAPL'];
  const clock = () => new Date('2026-12-21T23:00:00+08:00');
  const line = (code, date, price = 9.8) => {
    const f = Array(52).fill('');
    [f[1], f[2], f[3], f[4], f[5], f[6], f[30], f[33], f[34], f[35]] =
      ['fixture', code.slice(2), price, 10, 9.9, 28000, date + '150000', 10.2, 9.61, '1/28000/280000'];
    return 'v_' + (code.startsWith('hk') ? 'r_' + code : code) + '="' + f.join('~') + '";';
  };
  const bars = (time = '2026-12-21') => Object.freeze([
    Object.freeze({ time: '2026-12-18', open: 10, high: 10.5, low: 9.95, close: 10.1, volume: 2000 }),
    Object.freeze({ time, open: 10.2, high: 10.5, low: 10.15, close: 10.3, volume: 3200, amount: 32000 })
  ]);
  let oldFetch;
  hooks.beforeEach(() => { oldFetch = globalThis.fetch; });
  hooks.afterEach(() => { globalThis.fetch = oldFetch; });

  QUnit.test('收盘日柱不被同日较早且累计成交量更小的报价覆盖', t => {
    const items = [{ time: '2026-12-31', open: 18.63, high: 18.65, low: 18.21, close: 18.65, volume: 340503 }];
    const quote = { price: 18.42, volume: 259000, quoteDate: '20261231', updateTime: '20261231145000' };
    const now = new Date('2026-12-31T15:20:00+08:00');
    t.strictEqual(applyLiveQuoteToKline(items, quote, '1d', 'sh600850', now), items);
  });

  QUnit.test('actual parsed old quotes cannot alter current daily bars or chart series', t => {
    for (const code of codes) {
      for (const stale of [false, true]) {
        const q = { ...parseTencent(line(code, '20261218'))[0], stale };
        for (const time of ['2026-12-21', parseBeijingDateTimeToChartSeconds('2026-12-21')]) {
          const items = bars(time);
          const inst = { period: '1d', klineData: { code, items } }, calls = [];
          applyLiveTickToKlineChart({ updateKline: c => calls.push(c), updateVolume: c => calls.push(c),
            updateMA: c => calls.push(c) }, inst, q, clock());
          t.strictEqual(inst.klineData.items, items, code + ' / ' + stale + ' / ' + time);
          t.deepEqual(calls, [], 'does not update candle/volume/MA');
        }
      }
    }
  });

  QUnit.test('real refresh → chart initial/reload preserves server OHLCV through old or failed quotes', async t => {
    for (const code of codes) {
      let status = 'old';
      const items = bars();
      globalThis.fetch = async url => {
        if (String(url).includes('/api/cache/kline')) return Response.json({ ok: true, data: { code, items } });
        if (status === 'failure') throw new Error('fixture outage');
        return new Response(line(code, status === 'old' ? '20261218' : '20261221', status === 'old' ? 9.8 : 10.4));
      };
      const state = { watchList: [code], subscribed: new Set([code]), quotes: new Map() };
      const monitor = createMonitorController({ getState: () => state, fetchQuotes, clock });
      const inst = createChartState('1d');
      const mgr = new ChartRowManager({ getChartInstances: () => new Map([[code, inst]]), isExpanded: () => true,
        getQuote: () => state.quotes.get(code), getTradingDates: () => ['2026-12-18', '2026-12-21'],
        hasIntraday: false });
      let rendered = null, volumes = null;
      mgr.klineCtlMap.set(code, { setKline(data) { rendered = data; }, setVolume(data) { volumes = data; },
        clearMA() {}, setMA() {}, fitContent() {}, destroy() {} });
      try {
        await monitor.refresh();
        t.strictEqual(state.quotes.get(code)?.stale, false);
        await mgr.loadKline(code, { now: clock(), reloadIntraday: false });
        t.deepEqual(inst.klineData?.items, items, code + ' initial with old valid response');
        t.strictEqual(rendered?.at(-1)?.close, 10.3);
        t.strictEqual(volumes?.at(-1)?.value, 3200);
        // First obtain a real same-date snapshot, then fail the refresh: even the correct date is no longer live.
        status = 'current';
        await monitor.refresh();
        t.strictEqual(state.quotes.get(code)?.stale, false);
        status = 'failure';
        await monitor.refresh();
        t.strictEqual(state.quotes.get(code)?.stale, true);
        await mgr.loadKline(code, { now: clock(), reloadIntraday: false });
        t.deepEqual(inst.klineData?.items, items, code + ' same date but failed refresh');
        t.strictEqual(rendered?.at(-1)?.close, 10.3);
        t.strictEqual(volumes?.at(-1)?.value, 3200);
        status = 'current';
        await monitor.refresh();
        await mgr.loadKline(code, { now: clock(), reloadIntraday: false });
        t.strictEqual(inst.klineData?.items?.at(-1)?.close, 10.4);
        t.strictEqual(inst.klineData?.items?.at(-1)?.volume, 28000);
      } finally { monitor.stop(); mgr.destroyAll(); }
    }
  });

  QUnit.test('preserve same-day, newer-day, no-quote, minute and prior-day auction logic', t => {
    for (const code of codes) {
      const items = bars();
      const q = parseTencent(line(code, '20261221', 10.4))[0];
      t.strictEqual(applyLiveQuoteToKline(items, q, '1d', code, clock()).at(-1).close, 10.4);
      const newer = parseTencent(line(code, '20261222', 10.4))[0];
      const next = applyLiveQuoteToKline(items, newer, '1d', code, new Date('2026-12-22T23:00:00+08:00'));
      t.strictEqual(next.length, 3);
      t.strictEqual(next.at(-1).time, '2026-12-22');
      t.strictEqual(applyLiveQuoteToKline(items, null, '1d', code, clock()), items);
      t.strictEqual(applyLiveQuoteToKline(items, q, '5m', code, clock()), items);
      for (const period of ['1d', '1w', '1M']) {
        t.strictEqual(applyLiveQuoteToKline(items, { ...q, stale: true }, period, code, clock()), items);
      }
    }
    const items = bars(), q = parseTencent(line(codes[0], '20261218'))[0];
    t.strictEqual(applyLiveQuoteToKline(items, q, '1d', codes[0], new Date('2026-12-22T09:20:00+08:00')), items);
    // Futures use the trading day rather than the preceding evening's civil date.
    const night = { code: 'rb2510', price: 10.4, tradingDay: '2026-12-21', quoteDate: '20261218' };
    t.strictEqual(applyLiveQuoteToKline(items, night, '1d', night.code, clock()).at(-1).close, 10.4);
    t.strictEqual(applyLiveQuoteToKline(items, { ...night, tradingDay: '2026-12-18' }, '1d', night.code, clock()), items);
    t.strictEqual(applyLiveQuoteToKline(items, { code: codes[1], date: '2026-12-18', price: 9.8 }, '1d', codes[1], clock()), items);

  });
});
