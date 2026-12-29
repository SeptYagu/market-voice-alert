import { applyLiveQuoteToIntraday } from '../src/js/kline.js';
import { parseTencent, parseEastmoney } from '../src/js/parser.js';
import { getBeijingMinuteChartSeconds } from '../src/js/time.js';
import { applyLiveQuoteToIntradayChart } from '../src/js/controllers/chartRowController.js';
import { isLiveTradeDate } from '../src/js/marketSession.js';

function quoteAt(code, timestamp) {
  const fields = Array(52).fill('');
  [fields[1], fields[2], fields[3], fields[4], fields[5], fields[6], fields[30], fields[33], fields[34], fields[35]] =
    ['fixture', code.slice(2), 99, 100, 100, 200, timestamp, 110, 98, '1/200/2000000'];
  return parseTencent('v_' + (code.startsWith('hk') ? 'r_' : '') + code + '="' + fields.join('~') + '";')[0];
}

const point = time => ({ time, close: 110, high: 110, low: 109, open: 109, preClose: 100, volume: 100 });

QUnit.module('Exchange-local intraday ownership', () => {
  QUnit.test('HK normal/half day and US winter/summer quote attaches to the correct current minute', t => {
    for (const [code, iso, stamp, day] of [
      ['hk00700', '2026-12-21T11:45:00+08:00', '20261221114500', '2026-12-21'],
      ['hk00700', '2026-12-21T15:30:00+08:00', '20261221153000', '2026-12-21'],
      ['hk00700', '2027-02-05T11:59:00+08:00', '20270205115900', '2027-02-05'],
      ['usAAPL', '2026-12-21T23:30:00+08:00', '20261221103000', '2026-12-21'],
      ['usAAPL', '2026-12-22T00:30:00+08:00', '20261221113000', '2026-12-21'],
      ['usAAPL', '2026-07-08T00:30:00+08:00', '20260707123000', '2026-07-07'],
      ['usAAPL', '2026-12-25T01:59:00+08:00', '20261224125900', '2026-12-24'],
      ['usAAPL', '2026-11-28T01:59:00+08:00', '20261127125900', '2026-11-27']
    ]) {
      const now = new Date(iso);
      const time = getBeijingMinuteChartSeconds(now);
      const items = [point(time - 60)];
      const inst = { code, selectedTradeDate: day, intradayData: { items } };
      const writes = [];
      t.true(isLiveTradeDate(day, code, now), iso + ' market date');
      t.true(applyLiveQuoteToIntradayChart({ updatePoint: p => writes.push(p) }, inst, quoteAt(code, stamp), now), iso);
      t.deepEqual(inst.intradayData.items.map(p => [p.time, p.close]), [[time - 60, 110], [time, 99]], 'existing minute untouched');
      t.deepEqual(writes.map(p => [p.time, p.close]), [[time, 99]], 'chart right minute');
    }
  });

  QUnit.test('explicit previous/future minute, previous day, invalid or absent overseas timestamp cannot rewrite data', t => {
    for (const [code, market, iso, exact, delayed, previousDay, future] of [
      ['hk00700', 116, '2026-12-21T15:30:00+08:00', '20261221153000', '20261221151500', '20261218153000', '20261221153100'],
      ['usAAPL', 105, '2026-12-22T00:30:00+08:00', '20261221113000', '20261221111500', '20261218113000', '20261221113100'],
      ['usAAPL', 105, '2026-07-08T00:30:00+08:00', '20260707123000', '20260707121500', '20260706123000', '20260707123100']
    ]) {
      const now = new Date(iso), time = getBeijingMinuteChartSeconds(now), items = [point(time - 60)];
      for (const q of [quoteAt(code, delayed), quoteAt(code, previousDay), quoteAt(code, future), quoteAt(code, exact.slice(0, 12) + '99'),
        quoteAt(code, ''), { ...quoteAt(code, exact), stale: true }, parseEastmoney({ data: { f107: market, f57: code.slice(2), f43: 99000, f60: 100000 } })]) {
        t.strictEqual(applyLiveQuoteToIntraday(items, q, now), items, code + ' leaves unproven source data alone');
      }
      const inst = { code, selectedTradeDate: '2026-06-01', intradayData: { items } };
      t.false(applyLiveQuoteToIntradayChart({ updatePoint: () => t.ok(false, 'no write') }, inst, quoteAt(code, exact), now), 'explicit historical selection');
      const priorSession = [point(time - 24 * 3600)];
      t.strictEqual(applyLiveQuoteToIntraday(priorSession, quoteAt(code, exact), now), priorSession, 'no new day appended to old authority while refresh is pending');
    }
  });

  QUnit.test('foreign lunch, holiday, early close, regular close do not become fictitious trades', t => {
    for (const [code, iso, stamp] of [
      ['hk00700', '2026-12-21T12:05:00+08:00', '20261221120500'],
      ['hk00700', '2026-12-21T16:05:00+08:00', '20261221160500'],
      ['hk00700', '2026-12-25T10:30:00+08:00', '20261225103000'],
      ['hk00700', '2027-02-05T12:01:00+08:00', '20270205120100'],
      ['usAAPL', '2026-12-25T02:01:00+08:00', '20261224130100'],
      ['usAAPL', '2026-12-26T00:30:00+08:00', '20261225113000'],
      ['usAAPL', '2026-07-08T04:01:00+08:00', '20260707160100']
    ]) {
      const now = new Date(iso); const items = [point(getBeijingMinuteChartSeconds(now) - 60)];
      t.strictEqual(applyLiveQuoteToIntraday(items, quoteAt(code, stamp), now), items, iso);
    }
  });

  QUnit.test('domestic explicit timestamp belongs to its own minute; auction close and legacy untimed paths preserved', t => {
    const code = 'sh600519', now = new Date('2026-12-21T10:31:00+08:00'), time = getBeijingMinuteChartSeconds(now);
    const items = [point(time - 60)];
    for (const stamp of ['20261221101500', '20261218101500', '20261221103200']) {
      t.strictEqual(applyLiveQuoteToIntraday(items, quoteAt(code, stamp), now), items, stamp);
    }
    t.equal(applyLiveQuoteToIntraday(items, quoteAt(code, '20261221103130'), now).at(-1).time, time);
    t.equal(applyLiveQuoteToIntraday(items, quoteAt(code, ''), now).at(-1).time, time, 'legacy untimed fallback');
    const auction = new Date('2026-12-21T09:25:00+08:00'), openTime = getBeijingMinuteChartSeconds(auction);
    const open = applyLiveQuoteToIntraday([point(openTime - 60)], quoteAt(code, '20261221092500'), auction);
    t.equal(open.at(-1).time, openTime, 'valid 09:25 match');
    t.strictEqual(applyLiveQuoteToIntraday(open, quoteAt(code, '20261221092500'), new Date('2026-12-21T09:26:00+08:00')), open, 'matched point not overwritten after auction');
    const close = new Date('2026-12-21T11:30:00+08:00'), closeTime = getBeijingMinuteChartSeconds(close), morning = [point(closeTime)];
    const lunch = new Date('2026-12-21T12:01:00+08:00');
    t.strictEqual(applyLiveQuoteToIntraday(morning, quoteAt(code, '20261221101500'), lunch), morning, 'earlier snapshot cannot replace actual last bar');
    t.deepEqual(applyLiveQuoteToIntraday(morning, quoteAt(code, '20261221113000'), lunch).map(p => [p.time, p.close]), [[closeTime, 99]], 'timestamp-confirmed same minute closing correction');
  });
});
