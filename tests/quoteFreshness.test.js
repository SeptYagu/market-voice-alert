import { fetchQuotes } from '../src/js/api.js';
import { parseEastmoney } from '../src/js/parser.js';
import { ChartRowManager, applyLiveQuoteToIntradayChart } from '../src/js/controllers/chartRowController.js';
import { parseBeijingDateTimeToChartSeconds } from '../src/js/time.js';
import { createMonitorController } from '../src/js/controllers/monitorController.js';
import { createVoiceController } from '../src/js/controllers/voiceController.js';
import { evaluateAlerts } from '../src/js/alert.js';
import { speak, cancel, isSpeechSupported, setSpeechAdapter } from '../src/js/tts.js';
import { renderTableView, updateRowQuoteCells } from '../src/js/views/monitorTableView.js';

QUnit.module('Quote freshness across real callers', hooks => {
  const A = 'sh600000';
  const B = 'sh600001';
  const codes = [A, B];
  let originalFetch;
  hooks.beforeEach(() => { originalFetch = globalThis.fetch; });
  hooks.afterEach(() => {
    globalThis.fetch = originalFetch;
    cancel();
    setSpeechAdapter(null);
  });
  const response = (code, price) => ({ data: { f57: code.slice(2), f107: 1, f43: price, f60: 1000 } });

  function stubProviders(priceA, priceB) {
    globalThis.fetch = async url => {
      if (String(url).includes('/api/tencent/')) return new Response('');
      const code = String(url).includes('600001') ? B : A;
      return Response.json(response(code, code === A ? priceA : priceB));
    };
  }

  function monitorFixture() {
    let now = new Date('2026-09-09T10:00:00+08:00');
    const state = { watchList: codes, subscribed: new Set(codes), quotes: new Map() };
    const monitor = createMonitorController({ getState: () => state, fetchQuotes, clock: () => now });
    return { state, monitor, clock: () => now, tick: () => { now = new Date(now.getTime() + 5000); } };
  }

  QUnit.test('missing Eastmoney price is a missing quote rather than zero or NaN', async assert => {
    for (const price of ['-', '', '   ', 'not-a-price', null, undefined, false, [], {}]) {
      assert.strictEqual(parseEastmoney(response(A, price)), null, 'invalid price ' + JSON.stringify(price));
      stubProviders(price, 1020);
      const result = await fetchQuotes(codes);
      assert.deepEqual(result.quotes.map(q => [q.code, q.price, q.changePercent]), [[B, 10.2, 2]]);
      assert.deepEqual(result.failedCodes, [A]);
    }
    stubProviders('1000', 1020);
    const result = await fetchQuotes(codes);
    assert.deepEqual(result.quotes.map(q => [q.code, q.price, q.changePercent]), [[A, 10, 0], [B, 10.2, 2]]);
    assert.deepEqual(result.failedCodes, []);
    // Explicit numeric zero and a negative finite futures quote are distinct from missing data.
    assert.strictEqual(parseEastmoney(response(A, 0)).price, 0);
    const future = parseEastmoney({ data: { f57: 'CL00Y', f107: 102, f43: -1000 } });
    assert.strictEqual(future.code, 'GL_CL0');
    assert.true(future.price < 0);
  });

  QUnit.test('failed refresh keeps last effective price stale, alerts silent; recovery updates it', async assert => {
    const { state, monitor, tick } = monitorFixture();
    stubProviders(1080, 1100);
    await monitor.refresh();
    const lastUpdate = state.lastUpdate;
    const lastA = state.quotes.get(A).lastEffectiveTime;
    tick();
    stubProviders('-', 1110);
    await monitor.refresh();
    assert.deepEqual([state.quotes.get(A).price, state.quotes.get(A).stale], [10.8, true]);
    assert.deepEqual(state.failedCodes, [A]);
    assert.strictEqual(state.quotes.get(A).lastEffectiveTime, lastA, 'old effective time retained');
    assert.strictEqual(state.lastUpdate, lastUpdate, 'partial update is not complete');
    assert.deepEqual(evaluateAlerts(state.quotes, codes, 5, {}).triggered.map(q => q.code), [B]);
    tick();
    stubProviders(1090, 1120);
    await monitor.refresh();
    const recovered = state.lastUpdate;
    assert.true(recovered > lastUpdate);
    tick();
    globalThis.fetch = async () => { throw new Error('synthetic complete outage'); };
    await monitor.refresh();
    assert.ok(state.error.includes('行情数据源全部失败'));
    assert.deepEqual(state.failedCodes, codes);
    assert.deepEqual(codes.map(c => [state.quotes.get(c).price, state.quotes.get(c).stale]), [[10.9, true], [11.2, true]]);
    assert.strictEqual(state.lastUpdate, recovered);
    assert.deepEqual(evaluateAlerts(state.quotes, codes, 5, {}).triggered, []);
    tick();
    stubProviders(1030, 1040);
    await monitor.refresh();
    assert.deepEqual(codes.map(c => [state.quotes.get(c).price, state.quotes.get(c).stale]), [[10.3, false], [10.4, false]]);
    assert.deepEqual(state.failedCodes, []);
    assert.strictEqual(state.error, null);
    monitor.stop();
  });

  QUnit.test('canceled and superseded refreshes never mark a healthy quote stale', async assert => {
    const { state, monitor } = monitorFixture();
    stubProviders(1010, 1020);
    await monitor.refresh();
    const pending = [];
    globalThis.fetch = async () => new Promise((_resolve, reject) => pending.push(reject));
    const first = monitor.refresh();
    stubProviders(1030, 1040);
    await monitor.refresh();
    for (const reject of pending) reject(Object.assign(new Error('late abort'), { name: 'AbortError' }));
    await first;
    assert.deepEqual(codes.map(c => [state.quotes.get(c).price, state.quotes.get(c).stale]), [[10.3, false], [10.4, false]]);
    assert.deepEqual(state.failedCodes, []);
    const canceled = monitor.refresh();
    monitor.stop();
    await canceled;
    assert.false(state.quotes.get(A).stale);
    assert.strictEqual(state.error, null);
  });

  QUnit.test('stale quote cannot start periodic or queued speech, or seed dedup memory', async assert => {
    const { state, monitor, clock } = monitorFixture();
    const started = [];
    setSpeechAdapter({ speak(u) { started.push(u); }, cancel() {} });
    let skipUnchanged = true;
    const voice = createVoiceController({
      getCodes: () => codes, getQuotes: () => state.quotes, getTradingDates: () => [],
      getSettings: () => ({ enabled: true, skipUnchanged, volume: 50, smartSchedule: { enabled: false } }),
      saveSettings() {}, speech: { supported: isSpeechSupported, speak, cancel }, clock
    });
    stubProviders(1080, 1110);
    await monitor.refresh();
    speak('先播放已有消息');
    voice.speakSubscribed();
    stubProviders(null, 1110);
    await monitor.refresh();
    started[0].onend();
    assert.strictEqual(started[1]?.code, B, 'queued stale A skipped, healthy B still starts');
    while (started.at(-1)?.onend && started.length < 8) {
      const n = started.length;
      started.at(-1).onend();
      if (n === started.length) break;
    }
    assert.false(voice.inspect().memory.has(A), 'no completion for invalidated A');
    assert.true(voice.inspect().memory.has(B));
    skipUnchanged = false;
    const before = started.length;
    voice.speakSubscribed();
    assert.strictEqual(started[before]?.code, B, 'periodic without dedup skips stale A');
    cancel();
    skipUnchanged = true;
    stubProviders(1090, 1110);
    await monitor.refresh();
    const recovered = started.length;
    voice.speakSubscribed();
    assert.strictEqual(started[recovered]?.code, A, 'recovered A speaks normally');
    started[recovered]?.onend();
    assert.true(voice.inspect().memory.has(A));
    // Explicit manual playback remains available and does not depend on the timer.
    const manual = started.length;
    voice.speakManual(A);
    assert.strictEqual(started[manual]?.code, A);
    cancel();
    voice.stop();
    monitor.stop();
  });

  QUnit.test('closing notices and explicit manual test keep their original roles', assert => {
    let now = new Date('2026-09-09T14:59:00+08:00');
    let settings = { enabled: true, interval: 5000, volume: 50, smartSchedule: { enabled: true } };
    const quoteMap = new Map(codes.map((code, index) => [code, {
      code, price: 10 + index, changePercent: 1, stale: code === A
    }]));
    const started = [];
    setSpeechAdapter({ speak(u) { started.push(u); }, cancel() {} });
    const voice = createVoiceController({
      getCodes: () => codes, getQuotes: () => quoteMap, getTradingDates: () => ['2026-09-09'],
      getSettings: () => settings, saveSettings: patch => { settings = { ...settings, ...patch }; },
      speech: { supported: isSpeechSupported, speak, cancel }, clock: () => now,
      createWorker: () => { throw new Error('deterministic timer'); },
      timers: { setInterval: () => 1, clearInterval() {} }
    });
    voice.speakManual(A);
    assert.strictEqual(started[0]?.code, A, 'manual test remains explicit playback of displayed quote');
    cancel();
    voice.applySchedule();
    now = new Date('2026-09-09T15:00:00+08:00');
    voice.applySchedule();
    assert.strictEqual(started[1]?.text, '已收盘');
    started[1]?.onend();
    assert.strictEqual(started[2]?.code, B, 'fresh final snapshot, stale A not presented as close');
    started[2]?.onend();
    assert.strictEqual(started.length, 3);
    voice.stop();
  });

  QUnit.test('an old failed quote cannot write any intraday bar, while other codes still advance', async assert => {
    const { state, monitor, clock, tick } = monitorFixture();
    const date = '2026-09-09';
    const base = code => [{ time: parseBeijingDateTimeToChartSeconds(date + ' 09:59'), close: code === A ? 10.9 : 11,
      preClose: 10, high: 11, low: 10.5, volume: 20 }];
    const instances = new Map(codes.map(code => [code, { code, selectedTradeDate: date, intradayData: { items: base(code) } }]));
    const mgr = new ChartRowManager({ hasIntraday: true, getChartInstances: () => instances });
    const chartWrites = [];
    const ctl = { updatePoint: point => chartWrites.push(point) };
    for (const code of codes) mgr.intradayCtlMap.set(code, ctl);
    stubProviders(1080, 1100);
    await monitor.refresh();
    stubProviders('-', 1110);
    await monitor.refresh();
    const old = state.quotes.get(A);
    const healthy = state.quotes.get(B);
    assert.true(old.stale);
    assert.false(healthy.stale);
    const before = instances.get(A).intradayData;
    assert.false(mgr.applyLiveQuoteToIntraday(A, old, clock()), 'no old point appended');
    assert.strictEqual(instances.get(A).intradayData, before);
    assert.strictEqual(chartWrites.length, 0);
    assert.true(mgr.applyLiveQuoteToIntraday(B, healthy, clock()), 'healthy concurrent symbol still appends');
    assert.strictEqual(chartWrites[0].close, 11.1);

    const lunch = new Date(date + 'T12:15:00+08:00');
    assert.false(applyLiveQuoteToIntradayChart(ctl, instances.get(A), old, lunch), 'no old price overwrites last known real bar at lunch');
    assert.strictEqual(instances.get(A).intradayData, before);
    assert.strictEqual(chartWrites.length, 1);
    for (let i = 0; i < 12; i++) tick();
    stubProviders(1095, 1120);
    await monitor.refresh();
    assert.true(mgr.applyLiveQuoteToIntraday(A, state.quotes.get(A), clock()), 'recovered quote resumes its normal minute merge');
    assert.deepEqual(instances.get(A).intradayData.items.map(p => [p.time, p.close]),
      [[before.items[0].time, 10.9], [parseBeijingDateTimeToChartSeconds(date + ' 10:01'), 10.95]]);
  });

  QUnit.test('stale marker changes on the very same rendered row and clears on recovery', assert => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      const quote = { code: A, price: 10, stale: false };
      renderTableView(root, { watchList: [A], quotesMap: new Map([[A, quote]]), expandedCodes: new Set([A]) });
      const row = root.querySelector('tr[data-code="' + A + '"]');
      const cell = row.querySelector('td[data-field="price"]');
      updateRowQuoteCells(A, { ...quote, stale: true });
      assert.strictEqual(root.querySelector('tr[data-code="' + A + '"]'), row);
      assert.true(row.classList.contains('active'));
      assert.true(row.classList.contains('stale'));
      assert.strictEqual(row.getAttribute('data-stale'), 'true');
      assert.ok(cell.title.includes('未刷新'));
      updateRowQuoteCells(A, { ...quote, price: 11 });
      assert.false(row.classList.contains('stale'));
      assert.strictEqual(row.getAttribute('data-stale'), null);
      assert.strictEqual(cell.getAttribute('title'), null);
      assert.strictEqual(row.title, '点击关闭 K 线');
      assert.strictEqual(cell.textContent, '11.00');
    } finally { root.remove(); }
  });
});
