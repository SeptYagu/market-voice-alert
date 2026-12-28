import { fetchEastmoneyOne, fetchQuotes } from '../src/js/api.js';
import { normalizeCode, parseEastmoney } from '../src/js/parser.js';
import { createMonitorController } from '../src/js/controllers/monitorController.js';
import { createVoiceController } from '../src/js/controllers/voiceController.js';

QUnit.module('Single-security quote identity', hooks => {
  const bank = 'sz000001', index = 'sh000001', codes = [bank, index];
  const em = (symbol, market, price, name = 'fixture') =>
    ({ data: { f57: symbol, f107: market, f43: price * 100, f60: price * 100, f58: name } });
  const rows = [[bank, 'Bank', 10], [index, 'Index', 3300]];
  const tcLine = ([code, name, price]) => {
    const f = Array(40).fill('');
    [f[1], f[2], f[3], f[4]] = [name, code.slice(2), price, price];
    return 'v_' + code + '="' + f.join('~') + '";';
  };
  const oldFetch = globalThis.fetch;
  hooks.afterEach(() => { globalThis.fetch = oldFetch; });

  QUnit.test('provider market, not the user-input heuristic, identifies the instrument', t => {
    for (const [symbol, market, code] of [
      ['000001', 1, index], ['000001', '0', bank], ['600519', '1', 'sh600519'],
      ['900901', 1, 'sh900901'], ['399001', 0, 'sz399001'], ['200002', 0, 'sz200002'],
      ['430047', 0, 'bj430047'], ['835185', 0, 'bj835185'], ['920001', '0', 'bj920001']
    ]) t.strictEqual(parseEastmoney(em(symbol, market, 10))?.code, code);
    t.strictEqual(normalizeCode('000001'), bank, 'manual shorthand semantics unchanged');
  });

  QUnit.test('one domestic request does not accept a different or unproven identity', async t => {
    for (const [request, payload] of [
      [index, em('000001', 0, 81)], [bank, em('000001', 1, 82)], [index, em('000002', 1, 83)],
      ...[undefined, null, '-', ' ', false, [0], 17].map(m => [bank, em('000001', m, 84)]),
      [bank, em('sz000001', 1, 85)], ['sz835185', em('835185', 0, 86)]
    ]) {
      globalThis.fetch = async () => Response.json(payload);
      t.strictEqual(await fetchEastmoneyOne(request), null, JSON.stringify([request, payload]));
    }
  });

  QUnit.test('partial, all-primary, all-backup and solo batches keep full identities without extra requests', async t => {
    for (const [requested, primary] of [
      [codes, [bank]], [codes, [index]], [codes, codes], [codes, []], [[index], []]
    ]) {
      const fallback = [];
      globalThis.fetch = async url => {
        if (url.includes('/tencent/')) return new Response(rows.filter(([c]) => primary.includes(c)).map(tcLine).join('\n'));
        const secid = new URL(url, 'http://fixture.invalid').searchParams.get('secid');
        fallback.push(secid);
        const hit = rows.find(([code]) => secid === (code === index ? '1.000001' : '0.000001'));
        if (!hit) throw new Error('unexpected fixture request: ' + url);
        return Response.json(em('000001', hit[0] === index ? 1 : 0, hit[2], hit[1]));
      };
      const batch = await fetchQuotes(requested);
      t.deepEqual(batch.quotes.map(q => [q.code, q.name, q.price]).sort(), rows.filter(([c]) => requested.includes(c)).sort());
      t.deepEqual(batch.failedCodes, []);
      t.deepEqual(fallback, requested.filter(c => !primary.includes(c)).map(c => c === index ? '1.000001' : '0.000001'));
    }
  });

  QUnit.test('misdirected backup cannot overwrite primary or be announced as fresh; valid recovery speaks both', async t => {
    let market = 1;
    globalThis.fetch = async url => url.includes('/tencent/') ? new Response(tcLine(rows[0]))
      : Response.json(em('000001', market, 3300, 'Index'));
    const state = { watchList: codes, subscribed: new Set(codes), quotes: new Map() };
    const clock = () => new Date('2026-09-09T10:00:00+08:00');
    const monitor = createMonitorController({ getState: () => state, fetchQuotes, clock });
    const spoken = [];
    const voice = createVoiceController({ getCodes: () => codes, getQuotes: () => state.quotes, getTradingDates: () => [],
      getSettings: () => ({ enabled: true, skipUnchanged: false, smartSchedule: { enabled: false } }), saveSettings() {}, clock,
      speech: { supported: () => true, speak: (text, { code }) => spoken.push([code, text]), cancel() {} } });
    try {
      for (const valid of [true, false, true]) {
        market = valid ? 1 : 0;
        await monitor.refresh();
        t.deepEqual(codes.map(c => [state.quotes.get(c)?.name, state.quotes.get(c)?.price, state.quotes.get(c)?.stale]),
          [['Bank', 10, false], ['Index', 3300, !valid]]);
        t.deepEqual(state.failedCodes, valid ? [] : [index]);
        spoken.length = 0;
        voice.speakSubscribed();
        t.deepEqual(spoken.map(([c]) => c), valid ? codes : [bank]);
        t.true(spoken[0]?.[1].includes('Bank') && spoken[0][1].includes('10.00') && !spoken[0][1].includes('3300'));
        if (valid) t.true(spoken[1]?.[1].includes('Index') && spoken[1][1].includes('3300.00'));
      }
    } finally { voice.stop(); monitor.stop(); }
  });
});
