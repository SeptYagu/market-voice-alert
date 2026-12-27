import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { cachePath, readCache, writeCache } from '../server/cacheStore.js';
import {
  archiveIntradayDays,
  filterIntradaySessions,
  isHistoricalSnapshotComplete,
  getCachedIntraday,
  intradayArchiveParts
} from '../server/intradayService.js';
import {
  _internal as archiveJobInternal,
  getRecentChartCodes,
  maybeRunScheduledArchive,
  recordChartView,
  runIntradayArchive
} from '../server/intradayArchiveJob.js';
import {
  _internal as klineInternal,
  getCachedKline,
  requiredDailyDateFromCalendar
} from '../server/klineService.js';
import { okEnvelope } from '../server/utils.js';
import { filterKlineItemsByDate } from '../src/js/kline.js';
import { usStockStrategy } from '../src/js/marketSession.js';
import { parseEastmoneyTrends, parseTencentFiveDayMinute } from '../src/js/parser.js';
import { chartSecondsToTime, chartTimeToDate, parseBeijingDateTimeToChartSeconds } from '../src/js/time.js';

// Real day/query capture (trimmed, dates shifted to 2026-09-02..08).
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/tencent/day-query-sh600000.json', import.meta.url), 'utf8'));

function fixtureFor(code) {
  const payload = FIXTURE.data.sh600000;
  return { ...FIXTURE, data: { [code]: { ...payload, qt: { [code]: payload.qt.sh600000 } } } };
}

function isFiveDayRequest(url) {
  return url.hostname.endsWith('gtimg.cn') && url.pathname.includes('/day/query');
}

function completeDay(dateDash, { preClose = 0, close = 10.5 } = {}) {
  return {
    code: 'x',
    source: 'eastmoney-trends2',
    preClose,
    items: ['10:30', '15:00'].map((hhmm) => ({
      time: parseBeijingDateTimeToChartSeconds(`${dateDash} ${hhmm}`),
      close,
      price: close
    }))
  };
}

QUnit.module('US equity trading date', () => {
  QUnit.test('US intraday date filters keep actual closing ticks without inventing missing ones', assert => {
    const code = 'usAAPL';
    for (const [date, open, length, nextMidnight] of [
      ['2026-07-07', '21:30', 391, '2026-07-08T04:00:00Z'],
      ['2026-12-22', '22:30', 391, '2026-12-23T05:00:00Z'],
      ['2026-12-24', '22:30', 211, '2026-12-25T05:00:00Z']
    ]) {
      const start = parseBeijingDateTimeToChartSeconds(`${date} ${open}`);
      const row = (time, price) => {
        const stamp = new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ');
        return [stamp, price, price, price, price, 1, price].join(',');
      };
      const rows = Array.from({ length }, (_, i) => row(start + 60 * i, i === length - 1 ? 101 : 100));
      const next = Date.parse(nextMidnight);
      const nextDay = nextMidnight.slice(0, 10);
      assert.equal(usStockStrategy.getTradingDay(new Date(next)), nextDay, 'Date input remains an instant');
      assert.equal(usStockStrategy.getTradingDay(nextMidnight), nextDay, 'ISO input remains an instant');
      assert.equal(usStockStrategy.getTradingDay(next / 1000 + 8 * 3600 - 60), date, '23:59 New York chart minute');
      assert.equal(usStockStrategy.getTradingDay(next / 1000 + 8 * 3600), nextDay, '00:00 New York chart minute');
      for (const source of [rows, rows.slice(0, -1)]) {
        const raw = { data: { trends: [...source, row(next / 1000 + 8 * 3600, 999)] } };
        const unfiltered = parseEastmoneyTrends(raw, { code });
        const expected = unfiltered.items.slice(0, -1);
        const byParser = parseEastmoneyTrends(raw, { code, date }).items;
        const byServer = filterIntradaySessions(unfiltered, date, code).items;
        const byChart = filterKlineItemsByDate(unfiltered.items, date, code);
        for (const result of [byParser, byServer, byChart]) {
          assert.deepEqual(result, expected, `${date}: exactly the ${source.length} real input points for the session`);
        }
      }
    }
  });
});

QUnit.module('intraday sourcing: Tencent five-day minutes', hooks => {
  let original;
  hooks.beforeEach(() => { original = globalThis.fetch; });
  hooks.afterEach(() => { globalThis.fetch = original; });

  QUnit.test('parseTencentFiveDayMinute returns every day oldest first with its own prevClose', assert => {
    const days = parseTencentFiveDayMinute(FIXTURE, { code: 'sh600000' });
    assert.deepEqual(days.map(d => d.date), ['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08']);
    const day = days.find(d => d.date === '2026-09-07');
    assert.equal(day.name, '浦发银行');
    assert.equal(day.source, 'tencent-5day');
    assert.equal(day.preClose, 10.35, 'prec is the previous close of that day');
    assert.equal(chartTimeToDate(day.items[0].time), '2026-09-07');
    assert.equal(chartSecondsToTime(day.items[0].time), '09:30');
    assert.equal(day.items[0].price, 10.4);
    assert.equal(day.items[1].volume, Number(FIXTURE.data.sh600000.data[1].data[1].split(' ')[2]) - 13381,
      'cumulative volume is diffed per minute');
    assert.deepEqual(parseTencentFiveDayMinute({ data: {} }, { code: 'sh600000' }), []);
    assert.deepEqual(parseTencentFiveDayMinute(null, { code: 'sh600000' }), []);
  });

  QUnit.test('incident: a past day loads from Tencent while Eastmoney and AKTools are down', async assert => {
    const code = 'sh600101';
    const hosts = [];
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      hosts.push(url.hostname);
      if (isFiveDayRequest(url)) return Response.json(fixtureFor(code));
      throw new Error(`down: ${url.hostname}`);
    };
    const result = await getCachedIntraday({ code, date: '20260907', prevClose: 9.99 });
    assert.equal(result.data.source, 'tencent-5day');
    assert.false(result.stale);
    assert.equal(result.data.preClose, 10.35, "Tencent's own prevClose wins over the caller's");
    assert.equal(result.data.items.length, 7, 'rows after 15:00 are dropped');
    assert.equal(chartSecondsToTime(result.data.items.at(-1).time), '15:00');
    assert.notOk(hosts.some(h => h.includes('eastmoney')), 'Tencent answered first; Eastmoney never asked');
  });

  QUnit.test('one five-day answer archives the neighbouring complete days', async assert => {
    const code = 'sh600102';
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (isFiveDayRequest(url)) return Response.json(fixtureFor(code));
      throw new Error(`down: ${url.hostname}`);
    };
    await getCachedIntraday({ code, date: '20260907' });
    for (const dateKey of ['20260902', '20260903', '20260904', '20260908']) {
      const archived = await readCache(intradayArchiveParts(code, dateKey));
      assert.true(archived && archived.data.archiveComplete, `${dateKey} archived`);
    }
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('everything down'); };
    const later = await getCachedIntraday({ code, date: '20260904' });
    assert.equal(later.source, 'cache');
    assert.false(later.stale);
    assert.equal(later.data.items.length, 7);
    assert.equal(requests, 0, 'an archived day needs no upstream');
  });

  QUnit.test('today never archives the session that is still trading', async assert => {
    const days = parseTencentFiveDayMinute(fixtureFor('sh600103'), { code: 'sh600103' })
      .map(d => (d.date === '2026-09-08' ? { ...d, date: '2026-09-09' } : d));
    const written = await archiveIntradayDays('sh600103', days, { now: new Date() });
    assert.notOk(written.includes('2026-09-09'));
    assert.deepEqual(written, ['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-07']);
    assert.deepEqual(await archiveIntradayDays('sh600103', days, { now: new Date() }), [],
      'complete archives are not rewritten');
  });

  QUnit.test('completed HK and US Christmas Eve regular sessions archive and replay without upstream', async assert => {
    const date = '2026-12-24';
    const later = new Date('2026-12-26T10:00:00Z');
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('offline'); };
    for (const [code, first, tail, outside, closeStamp] of [
      ['hk00700', '2026-12-24 09:31', '2026-12-24 12:00', '2026-12-24 13:01', '2026-12-24T12:00:00+08:00'],
      ['usAAPL', '2026-12-24 22:31', '2026-12-25 01:59', '2026-12-25 02:01', '2026-12-25T02:00:00+08:00']
    ]) {
      const bars = [first, tail, outside].map(t => ({ time: parseBeijingDateTimeToChartSeconds(t), close: 10 }));
      const day = { date, code, items: bars.slice(0, 2) };
      const atClose = Date.parse(closeStamp);
      assert.false(isHistoricalSnapshotComplete(atClose + 299999, date, day, code), 'five-minute cushion remains');
      assert.true(isHistoricalSnapshotComplete(atClose + 300000, date, day, code));
      assert.false(isHistoricalSnapshotComplete(+later, date, { ...day, items: [bars[0], { ...bars[1], time: bars[1].time - 600 }] }, code), 'partial tail still rejected');
      assert.false(isHistoricalSnapshotComplete(+later, date, { ...day, items: bars }, code), 'post-close tail is not evidence of the regular close');
      assert.deepEqual(await archiveIntradayDays(code, [{ ...day, items: bars }], { now: later }), [date]);
      const result = await getCachedIntraday({ code, date, now: later });
      assert.equal(result.source, 'cache'); assert.false(result.stale);
      assert.deepEqual(result.data.items, day.items, 'out-of-session bar was not archived');
      assert.deepEqual(await archiveIntradayDays(code, [day], { now: later }), [], 'no duplicate writes');
    }
    assert.equal(requests, 0);
  });

  QUnit.test('archives written under the old prevClose key are still served', async assert => {
    const code = 'sh600104';
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('down'); };
    await writeCache(['intraday', code, '20260907-10p0000.json'], {
      generatedAt: Date.parse('2026-09-08T01:00:00Z'),
      data: completeDay('2026-09-07')
    });
    const result = await getCachedIntraday({ code, date: '20260907', prevClose: 10 });
    assert.equal(result.source, 'cache');
    assert.equal(requests, 0);
    assert.equal(result.data.preClose, 10, "the caller's prevClose fills a snapshot that has none");
    assert.equal(Number(result.data.items[0].percent.toFixed(2)), 5, 'percent is recomputed from it');
  });

  QUnit.test('shared intraday refresh applies the prior close separately for each caller', async assert => {
    const code = 'sh600106';
    const date = '20260907';
    let minuteRequests = 0;
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (isFiveDayRequest(url)) return Response.json({ data: {} });
      if (url.pathname.endsWith('/stock_zh_a_hist_min_em')) {
        minuteRequests++;
        return Response.json([{ 时间: '2026-09-07 15:00:00', 开盘: 12, 收盘: 12, 最高: 12, 最低: 12 }]);
      }
      throw new Error(`unexpected upstream: ${url.hostname}`);
    };
    const [first, second] = await Promise.all([
      getCachedIntraday({ code, date, prevClose: 10 }),
      getCachedIntraday({ code, date, prevClose: 8 })
    ]);
    assert.equal(minuteRequests, 1, 'same code and date share a fetch');
    assert.deepEqual([first.data.preClose, second.data.preClose], [10, 8]);
    assert.deepEqual([first, second].map(r => Math.round(r.data.items[0].changePercent)), [20, 50]);
    const stored = await readCache(intradayArchiveParts(code, date));
    assert.strictEqual(stored.data.preClose, 0, 'the shared cache stores no caller fallback');
    assert.strictEqual(stored.data.items[0].percent, 0);
    const third = await getCachedIntraday({ code, date, prevClose: 6 });
    assert.strictEqual(third.source, 'cache');
    assert.strictEqual(third.data.preClose, 6);
  });

  QUnit.test('old AKTools snapshots no longer reuse another caller’s prior close', async assert => {
    const code = 'sh600107';
    const date = '20260907';
    const parts = intradayArchiveParts(code, date);
    const data = completeDay('2026-09-07', { preClose: 7, close: 12 });
    await writeCache(parts, {
      generatedAt: Date.parse('2026-09-08T01:00:00Z'),
      data: { ...data, source: 'aktools-stock_zh_a_hist_min_em', items: data.items.map(item => ({
        ...item, preClose: 7, percent: 71, changePercent: 71
      })) }
    });
    const withFallback = await getCachedIntraday({ code, date, prevClose: 8 });
    assert.strictEqual(withFallback.source, 'cache');
    assert.strictEqual(withFallback.data.preClose, 8);
    assert.strictEqual(withFallback.data.items[0].percent, 50);
    const withoutFallback = await getCachedIntraday({ code, date });
    assert.strictEqual(withoutFallback.data.preClose, 0);
    assert.strictEqual(withoutFallback.data.items[0].percent, 0);
    assert.strictEqual((await readCache(parts)).data.preClose, 7, 'legacy read correction does not rewrite disk');
  });

  QUnit.test('a past day no source has is answered empty and not cached', async assert => {
    const code = 'sh600105';
    klineInternal.resetEastmoneyBreaker();
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (isFiveDayRequest(url)) return Response.json(fixtureFor(code));
      if (url.pathname.startsWith('/api/public/')) return Response.json([]);
      if (url.hostname.includes('eastmoney')) {
        return Response.json({ data: { code: '600105', market: 1, name: 'fixture',
          klines: ['2026-09-08 10:00,10,10.1,10.2,9.9,200,20100,0,1,0,0'] } });
      }
      throw new Error(`down: ${url.hostname}`);
    };
    const result = await getCachedIntraday({ code, date: '20260901' });
    assert.equal(result.data.items.length, 0);
    assert.equal(result.data.source, 'none');
    assert.equal(await readCache(intradayArchiveParts(code, '20260901')), null, 'empty answer not written');
  });
});

QUnit.module('intraday close-time archive job', hooks => {
  hooks.beforeEach(() => archiveJobInternal.reset());
  hooks.afterEach(() => archiveJobInternal.reset());

  QUnit.test('records only A-share chart views', async assert => {
    recordChartView('sh600201');
    recordChartView('600202');
    recordChartView('hk00700');
    recordChartView('usAAPL');
    recordChartView('GL_CL');
    const codes = await getRecentChartCodes();
    assert.true(codes.includes('sh600201'));
    assert.true(codes.includes('sh600202'));
    assert.notOk(codes.some(c => !/^(sh|sz|bj)\d{6}$/.test(c)));
  });

  QUnit.test('archives every complete past day for each recent code', async assert => {
    const calls = [];
    const fetchDays = async ({ code }) => {
      calls.push(code);
      if (code === 'sh600204') throw new Error('Tencent down');
      return parseTencentFiveDayMinute(fixtureFor(code), { code });
    };
    const result = await runIntradayArchive({ codes: ['sh600203', 'sh600204'], now: new Date(), fetchDays });
    assert.deepEqual(calls.sort(), ['sh600203', 'sh600204']);
    assert.deepEqual(result.archived.sh600203, ['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08']);
    assert.deepEqual(result.failed, ['sh600204']);
    assert.true((await readCache(intradayArchiveParts('sh600203', '20260908'))).data.archiveComplete);
  });

  QUnit.test('the scheduler retries only missing archives once after cooldown and restart', async assert => {
    const meta = ['meta', 'recent-chart-codes.json'];
    const originalMeta = await readCache(meta, { skipTouch: true });
    const [ok, recovers, empty, filledByChart] = ['sh600206', 'sh600207', 'sh600208', 'sh600209'];
    const clock = minute => new Date(`2026-09-08T07:${minute}:00Z`);
    const calls = [];
    const originalFetch = globalThis.fetch;
    let recovering = false;
    globalThis.fetch = async raw => {
      const code = new URL(raw).searchParams.get('code');
      calls.push(code);
      if (code === empty || code === filledByChart) return Response.json({ data: {} });
      if (code === recovers && !recovering) throw new Error('temporary upstream error');
      return Response.json(fixtureFor(code));
    };
    const run = minute => maybeRunScheduledArchive({ now: clock(minute), logger: null });
    try {
      await writeCache(meta, { data: { codes: {} } });
      for (const code of [ok, recovers, empty, filledByChart]) recordChartView(code, clock('10').getTime());
      await run('10');
      assert.deepEqual(calls.splice(0).sort(), [ok, recovers, empty, filledByChart]);
      assert.notOk(await readCache(intradayArchiveParts(recovers, '20260908')));
      assert.deepEqual(await archiveIntradayDays(filledByChart,
        parseTencentFiveDayMinute(fixtureFor(filledByChart), { code: filledByChart }).filter(day => day.date === '2026-09-08'),
        { now: clock('11') }), ['2026-09-08'], 'a chart request can fill the gap before the retry');
      archiveJobInternal.reset();
      assert.strictEqual(await run('24'), null, 'retry cannot run before its 15-minute cooldown');
      assert.deepEqual(calls, []);
      recovering = true;
      await Promise.all([run('25'), run('25')]);
      assert.deepEqual(calls.splice(0).sort(), [recovers, empty], 'retry targets only missing codes and coalesces ticks');
      assert.true((await readCache(intradayArchiveParts(recovers, '20260908')))?.data.archiveComplete === true);
      archiveJobInternal.reset();
      assert.strictEqual(await run('55'), null, 'empty sessions cannot cause unbounded retries');
      assert.deepEqual(calls, []);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalMeta) await writeCache(meta, originalMeta, { skipPrune: true });
      else await rm(cachePath(...meta), { force: true });
    }
  });

  QUnit.test('the scheduler archives today after 15:10 and chart reads preserve it', async assert => {
    const code = 'sh600205';
    const before = new Date('2026-09-08T07:09:00Z');
    const after = new Date('2026-09-08T07:10:00Z');
    const original = globalThis.fetch;
    let calls = 0;
    recordChartView(code, before.getTime());
    globalThis.fetch = async (raw) => {
      calls++;
      if (isFiveDayRequest(new URL(raw))) return Response.json(fixtureFor(code));
      throw new Error('unexpected upstream');
    };
    try {
      assert.strictEqual(await maybeRunScheduledArchive({ now: before, logger: null }), null);
      assert.strictEqual(calls, 0);
      const result = await maybeRunScheduledArchive({ now: after, logger: null });
      assert.ok(result.archived[code]?.includes('2026-09-08'), 'today is archived at the close');
      const stored = await readCache(intradayArchiveParts(code, '20260908'));
      assert.true(stored?.data.archiveComplete === true, 'same-day archive is written as complete');
      assert.strictEqual(await maybeRunScheduledArchive({ now: after, logger: null }), null, 'daily run is not repeated');
      const callsAfterJob = calls;
      const chart = await getCachedIntraday({ code, date: '20260908', now: after });
      assert.strictEqual(chart.source, 'cache', 'after-close reads use the archive, not the 10-second live TTL');
      assert.strictEqual(calls, callsAfterJob);
    } finally {
      globalThis.fetch = original;
    }
  });
});

QUnit.module('kline sourcing: coverage and force', hooks => {
  let original;
  hooks.beforeEach(() => {
    original = globalThis.fetch;
    klineInternal.resetEastmoneyBreaker();
    klineInternal.resetTencentCooldowns();
  });
  hooks.afterEach(() => { globalThis.fetch = original; });

  const eastmoneyDaily = (dates) => Response.json({ data: { code: '600301', market: 1, name: 'fixture',
    klines: dates.map(d => `${d},10,10.1,10.2,9.9,200,20100,0,1,0,0`) } });
  const legacyDaily = (code, dates) => Response.json({ code: 0, data: { [code]: {
    day: dates.map(d => [d, '10', '11', '12', '9', '100']) } } });

  QUnit.test('requiredDailyDateFromCalendar asks for the last closed trading day', assert => {
    const dates = ['2026-09-03', '2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10'];
    assert.equal(requiredDailyDateFromCalendar(dates, new Date('2026-09-09T02:00:00Z')), '2026-09-08');
    assert.equal(requiredDailyDateFromCalendar(dates, new Date('2026-09-06T02:00:00Z')), '2026-09-04', 'weekend');
    assert.equal(requiredDailyDateFromCalendar([], new Date()), '', 'no calendar, no check');
    assert.equal(requiredDailyDateFromCalendar(dates, new Date('2026-12-01T02:00:00Z')), '', 'outside the calendar');
  });

  QUnit.test('a source missing the required day falls through to the next one', async assert => {
    const code = 'sh600301';
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (url.hostname.includes('eastmoney')) return eastmoneyDaily(['2026-09-03', '2026-09-04']);
      if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-04', '2026-09-07', '2026-09-08']);
      throw new Error(`down: ${url.hostname}`);
    };
    const result = await klineInternal.fetchKlineNetwork(code, '1d', undefined, { requiredDate: '2026-09-08' });
    assert.equal(result.upstreamSource, 'tencent-legacy');
    assert.deepEqual(result.coverage, {
      requiredDate: '2026-09-08', lastBarDate: '2026-09-08', gap: false, sources: ['eastmoney', 'tencent-legacy']
    });
  });

  QUnit.test('when every source lacks the day the best answer is marked as a gap', async assert => {
    const code = 'sh600302';
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (url.hostname.includes('eastmoney')) return eastmoneyDaily(['2026-09-03', '2026-09-04']);
      if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-04', '2026-09-07']);
      throw new Error(`down: ${url.hostname}`);
    };
    const result = await klineInternal.fetchKlineNetwork(code, '1d', undefined, { requiredDate: '2026-09-08' });
    assert.equal(result.upstreamSource, 'tencent-legacy', 'the newer of the two answers');
    assert.true(result.coverage.gap);
    assert.equal(result.coverage.lastBarDate, '2026-09-07');
  });

  QUnit.test('daily coverage requires the exact date even when a newer bar exists', async assert => {
    const code = 'sh600306';
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      if (url.hostname.includes('eastmoney')) return eastmoneyDaily(['2026-09-07', '2026-09-09']);
      if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-07', '2026-09-08']);
      throw new Error(`down: ${url.hostname}`);
    };
    const result = await klineInternal.fetchKlineNetwork(code, '1d', undefined, { requiredDate: '2026-09-08' });
    assert.strictEqual(result.upstreamSource, 'tencent-legacy');
    assert.true(result.items.some(item => item.time === '2026-09-08'));
    assert.false(result.coverage.gap);
  });

  QUnit.test('daily coverage refreshes a fresh snapshot with obsolete coverage, but not HK data', async assert => {
    const calendar = ['calendar', 'trade-dates.json'];
    const originalCalendar = await readCache(calendar, { skipTouch: true });
    const code = 'sh600307';
    const hkCode = 'hk00700';
    let eastmoneyCalls = 0;
    globalThis.fetch = async raw => {
      if (!new URL(raw).hostname.includes('eastmoney')) throw new Error('unexpected upstream');
      eastmoneyCalls++;
      return eastmoneyDaily(['2026-09-08', '2026-09-09']);
    };
    const oldData = {
      items: [{ time: '2026-09-07' }, { time: '2026-09-09' }],
      coverage: { requiredDate: '2026-09-08', lastBarDate: '2026-09-09', gap: false, sources: ['eastmoney'] }
    };
    try {
      await writeCache(calendar, { data: { dates: ['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10'] } });
      await writeCache(['kline', code, '1d.json'], { data: oldData });
      await writeCache(['kline', hkCode, '1d.json'], { data: oldData });
      const hk = await getCachedKline({ code: hkCode });
      assert.strictEqual(hk.source, 'cache');
      assert.notOk(hk.data.coverage, 'an A-share calendar does not describe HK coverage');
      assert.strictEqual(eastmoneyCalls, 0);
      const now = new Date('2026-09-09T02:00:00Z');
      const updated = await getCachedKline({ code, force: true, now });
      assert.strictEqual(updated.source, 'network', 'force throttle cannot reuse invalid coverage');
      assert.true(updated.data.items.some(it => it.time === '2026-09-08'));
      assert.strictEqual((await getCachedKline({ code, now })).source, 'cache');
      assert.strictEqual(eastmoneyCalls, 1);
    } finally {
      if (originalCalendar) await writeCache(calendar, originalCalendar);
      else await rm(cachePath(...calendar), { force: true });
    }
  });

  QUnit.test('force refetches a fresh cache entry older than the minimum age', async assert => {
    const code = 'sh600303';
    let requests = 0;
    globalThis.fetch = async raw => {
      const url = new URL(raw);
      requests++;
      if (url.hostname.includes('eastmoney')) return eastmoneyDaily(['2026-09-07', '2026-09-08']);
      throw new Error(`down: ${url.hostname}`);
    };
    await writeCache(['kline', code, '1d.json'], { generatedAt: Date.now() - 120_000,
      data: { items: [{ time: '2026-09-04', open: 1, close: 1, high: 1, low: 1 }] } });
    const cached = await getCachedKline({ code, period: '1d' });
    assert.equal(cached.source, 'cache');
    assert.equal(requests, 0);
    const forced = await getCachedKline({ code, period: '1d', force: true });
    assert.equal(forced.source, 'network');
    assert.equal(forced.data.items.at(-1).time, '2026-09-08');
    const again = await getCachedKline({ code, period: '1d', force: true });
    assert.equal(again.source, 'cache', 'a second forced reload within 30 s reuses the answer');
  });

  // Eastmoney stub: `mode` 'unreachable' (connect failure), 'hang' (never
  // answers until the timeout aborts it), 'http502', or 'ok'.
  function stubUpstreams(code, mode, calls) {
    globalThis.fetch = async (raw, init = {}) => {
      const url = new URL(raw);
      if (url.hostname.includes('eastmoney')) {
        calls.push(url.hostname);
        if (mode === 'unreachable') throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
        if (mode === 'hang') {
          return new Promise((resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          });
        }
        if (mode === 'http502') return new Response('', { status: 502 });
        return eastmoneyDaily(['2026-09-07', '2026-09-08']);
      }
      if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-07', '2026-09-08']);
      throw new Error(`down: ${url.hostname}`);
    };
  }

  QUnit.test('unreachable Eastmoney opens the breaker after one request', async assert => {
    const calls = [];
    stubUpstreams('sh600311', 'unreachable', calls);
    const first = await klineInternal.fetchKlineNetwork('sh600311', '1d');
    assert.equal(first.upstreamSource, 'tencent-legacy');
    assert.equal(calls.length, 6, 'one round: 3 hosts x 2 attempts');
    assert.ok(klineInternal.getEastmoneyBreakerState().disabledUntil > Date.now(), 'breaker open at once');
    const second = await klineInternal.fetchKlineNetwork('sh600311', '1d');
    assert.equal(second.upstreamSource, 'tencent-legacy');
    assert.equal(calls.length, 6, 'the next request skips Eastmoney');
  });

  QUnit.test('a hanging Eastmoney costs at most its time budget', async assert => {
    const calls = [];
    klineInternal.setEastmoneyTimings({ attemptMs: 40, budgetMs: 100 });
    stubUpstreams('sh600312', 'hang', calls);
    const started = Date.now();
    const result = await klineInternal.fetchKlineNetwork('sh600312', '1d');
    assert.ok(Date.now() - started < 2000, `answered in ${Date.now() - started} ms`);
    assert.equal(result.upstreamSource, 'tencent-legacy');
    assert.ok(calls.length >= 1 && calls.length <= 3, `${calls.length} attempts fit in the budget`);
    assert.ok(klineInternal.getEastmoneyBreakerState().disabledUntil > Date.now(), 'no host answered: breaker open');
  });

  QUnit.test('a sub-millisecond remainder cannot start another Eastmoney attempt', async assert => {
    const originalNow = performance.now;
    const originalTimeout = AbortSignal.timeout;
    // Node's millisecond timeout may fire a fraction of a millisecond early.
    // Keep the production one-millisecond floor and exercise the residue
    // deterministically without sleeping or weakening the existing real-timer test.
    const code = 'sh600312';
    for (const { attemptMs, budgetMs } of [{ attemptMs: 40, budgetMs: 100 }, { attemptMs: 4000, budgetMs: 6000 }]) {
      klineInternal.resetEastmoneyBreaker();
      klineInternal.resetTencentCooldowns();
      klineInternal.setEastmoneyTimings({ attemptMs, budgetMs });
      const base = performance.now();
      let elapsed = 0;
      const requests = [];
      let localTimeout = null;
      const restoreClock = () => {
        performance.now = originalNow;
        AbortSignal.timeout = originalTimeout;
      };
      try {
        performance.now = () => base + elapsed;
        AbortSignal.timeout = (ms) => {
          const controller = new AbortController();
          localTimeout = { controller, ms };
          return controller.signal;
        };
        globalThis.fetch = async (raw, { signal } = {}) => {
          const url = new URL(raw);
          if (!url.hostname.includes('eastmoney')) {
            restoreClock();
            if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-08']);
            throw new Error('offline');
          }
          const { controller, ms } = localTimeout;
          requests.push(elapsed);
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            queueMicrotask(() => {
              elapsed += ms - 0.49;
              controller.abort(new DOMException('Fixture timeout', 'TimeoutError'));
            });
          });
        };
        const result = await klineInternal.fetchKlineNetwork(code, '1d');
        assert.equal(requests.length, 3, 'all three hosts receive one attempt');
        assert.ok(requests.every(start => budgetMs - start >= 1), 'never issue a request with less than one millisecond left');
        assert.equal(result.upstreamSource, 'tencent-legacy');
        assert.ok(klineInternal.getEastmoneyBreakerState().disabledUntil > Date.now());
      } finally {
        restoreClock();
      }
    }
  });

  QUnit.test('a hanging primary leaves time to try a healthy mirror', async assert => {
    const hosts = [];
    klineInternal.setEastmoneyTimings({ attemptMs: 70, budgetMs: 110 });
    globalThis.fetch = async (raw, { signal }) => {
      const host = new URL(raw).hostname;
      hosts.push(host);
      if (host === 'push2his.eastmoney.com') {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (host === '90.push2his.eastmoney.com') return eastmoneyDaily(['2026-09-08']);
      throw new Error(`unexpected upstream: ${host}`);
    };
    const result = await klineInternal.fetchKlineNetwork('sh600315', '1d').catch(error => error);
    assert.strictEqual(result.upstreamSource, 'eastmoney');
    assert.deepEqual(hosts, ['push2his.eastmoney.com', '90.push2his.eastmoney.com']);
  });

  QUnit.test('a body AbortError without caller cancellation still falls back to Tencent', async assert => {
    const code = 'sh600316';
    klineInternal.setEastmoneyTimings({ attemptMs: 25, budgetMs: 75 });
    globalThis.fetch = async (raw, { signal }) => {
      const url = new URL(raw);
      if (url.hostname.includes('eastmoney')) {
        return { ok: true, json: () => new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Body timed out', 'AbortError')), { once: true });
        }) };
      }
      if (url.searchParams.get('param')) return legacyDaily(code, ['2026-09-08']);
      throw new Error(`unexpected upstream: ${url.hostname}`);
    };
    const result = await klineInternal.fetchKlineNetwork(code, '1d').catch(error => error);
    assert.strictEqual(result.upstreamSource, 'tencent-legacy');
  });

  QUnit.test('caller cancellation with a custom reason stops the entire source chain', async assert => {
    const controller = new AbortController();
    const reason = new Error('chart closed');
    const calls = [];
    globalThis.fetch = async (raw, { signal }) => {
      calls.push(new URL(raw).hostname);
      signal.throwIfAborted();
      return { ok: true, json: async () => { controller.abort(reason); signal.throwIfAborted(); } };
    };
    const error = await klineInternal.fetchKlineNetwork('sh600317', '1d', controller.signal).catch(err => err);
    assert.strictEqual(error, reason);
    assert.deepEqual(calls, ['push2his.eastmoney.com']);
    assert.strictEqual(klineInternal.getEastmoneyBreakerState().failures, 0, 'cancellation is not an upstream failure');
  });

  QUnit.test('concurrent all-host failures only open one breaker generation', async assert => {
    const calls = [];
    stubUpstreams('sh600318', 'unreachable', calls);
    const results = await Promise.all([
      klineInternal.fetchKlineNetwork('sh600318', '1d'),
      klineInternal.fetchKlineNetwork('sh600318', '1d'),
      klineInternal.fetchKlineNetwork('sh600318', '1d')
    ]);
    assert.true(results.every(result => result.upstreamSource === 'tencent-legacy'));
    assert.strictEqual(klineInternal.getEastmoneyBreakerState().trips, 1);
  });

  QUnit.test('HTTP errors still need three failed rounds to open the breaker', async assert => {
    const calls = [];
    stubUpstreams('sh600313', 'http502', calls);
    await klineInternal.fetchKlineNetwork('sh600313', '1d');
    const state = klineInternal.getEastmoneyBreakerState();
    assert.equal(state.failures, 1);
    assert.equal(state.disabledUntil, 0, 'hosts answered: one strike only');
  });

  QUnit.test('after the cooldown one request probes Eastmoney; a failed probe doubles the cooldown', async assert => {
    const calls = [];
    klineInternal.setEastmoneyTimings({ attemptMs: 40, budgetMs: 100 });
    for (let i = 0; i < 3; i++) klineInternal.recordEastmoneyFailure();
    klineInternal.expireEastmoneyCooldown();
    stubUpstreams('sh600314', 'hang', calls);
    const [probe, other] = await Promise.all([
      klineInternal.fetchKlineNetwork('sh600314', '1d'),
      klineInternal.fetchKlineNetwork('sh600314', '1d')
    ]);
    assert.equal(probe.upstreamSource, 'tencent-legacy');
    assert.equal(other.upstreamSource, 'tencent-legacy');
    assert.ok(calls.length <= 3, `only the probe asked Eastmoney (${calls.length} attempts)`);
    const state = klineInternal.getEastmoneyBreakerState();
    assert.equal(state.trips, 2);
    assert.false(state.probing);
    assert.ok(state.disabledUntil - Date.now() > 90_000, 'second cooldown is two minutes');

    klineInternal.expireEastmoneyCooldown();
    stubUpstreams('sh600314', 'ok', calls);
    const recovered = await klineInternal.fetchKlineNetwork('sh600314', '1d');
    assert.equal(recovered.upstreamSource, 'eastmoney');
    assert.deepEqual(klineInternal.getEastmoneyBreakerState(), { failures: 0, disabledUntil: 0, trips: 0, probing: false });
  });

  QUnit.test('okEnvelope passes the upstream error of a stale answer through', assert => {
    const envelope = okEnvelope({ source: 'stale', stale: true, generatedAt: 1, ttlMs: 1, data: {}, upstreamError: 'HTTP 502' });
    assert.equal(envelope.upstreamError, 'HTTP 502');
    assert.notOk('upstreamError' in okEnvelope({ source: 'cache', generatedAt: 1, ttlMs: 1, data: {} }));
  });
});
