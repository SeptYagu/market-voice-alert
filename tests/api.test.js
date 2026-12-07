import {
  buildTencentUrl,
  buildEastmoneyUrl,
  buildSinaFutureUrl,
  splitCodes,
  fetchQuotes,
  fetchKline,
  fetchIntraday,
  EASTMONEY_FIELDS,
  onKlineUpdated,
  clearKlineRevalidateThrottle
} from '../src/js/api.js';
import { parseEastmoneyTrends } from '../src/js/parser.js';
import { klineCacheClear, setStorageAdapter } from '../src/js/storage.js';

function createMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
}

QUnit.module('api.buildTencentUrl', () => {
  QUnit.test('single code', (t) => {
    t.equal(buildTencentUrl('sh600519'), '/api/tencent/q=sh600519');
  });
  QUnit.test('multiple codes joined with comma', (t) => {
    t.equal(
      buildTencentUrl(['sh600519', 'sz000001', 'bj830799']),
      '/api/tencent/q=sh600519,sz000001,bj830799'
    );
  });
  QUnit.test('filters invalid codes', (t) => {
    t.equal(
      buildTencentUrl(['sh600519', 'invalid', 'nf2105', 'sz000001']),
      '/api/tencent/q=sh600519,sz000001'
    );
  });
  QUnit.test('lowercases', (t) => {
    t.equal(buildTencentUrl('SH600519'), '/api/tencent/q=sh600519');
  });
  QUnit.test('null for empty', (t) => {
    t.equal(buildTencentUrl([]), null);
    t.equal(buildTencentUrl(['invalid']), null);
    t.equal(buildTencentUrl(null), null);
  });
});

QUnit.module('api.buildEastmoneyUrl', () => {
  QUnit.test('sh code maps to market 1', (t) => {
    const url = buildEastmoneyUrl('sh600519');
    t.ok(url.includes('secid=1.600519'), `got: ${url}`);
    t.ok(url.includes(EASTMONEY_FIELDS), 'includes fields');
  });
  QUnit.test('sz code maps to market 0', (t) => {
    const url = buildEastmoneyUrl('sz000001');
    t.ok(url.includes('secid=0.000001'), `got: ${url}`);
  });
  QUnit.test('bj code maps to market 0', (t) => {
    const url = buildEastmoneyUrl('bj830799');
    t.ok(url.includes('secid=0.830799'), `got: ${url}`);
  });
  QUnit.test('null for invalid code', (t) => {
    t.equal(buildEastmoneyUrl('invalid'), null);
    t.equal(buildEastmoneyUrl(''), null);
    t.equal(buildEastmoneyUrl('nf2105'), null);
  });
});

QUnit.module('parser.parseEastmoneyTrends', () => {
  QUnit.test('parseEastmoneyTrends maps rows and computes percent from preClose', (t) => {
    const out = parseEastmoneyTrends({
      data: {
        code: '600519',
        market: 1,
        name: '贵州茅台',
        preClose: 100,
        trends: [
          '2026-06-05 09:30,100,101,102,99,10,101000,100.5',
          '2026-06-05 09:31,101,102,103,100,20,204000,101.2'
        ]
      }
    }, { date: '2026-06-05' });
    t.equal(out.source, 'eastmoney-trends2');
    t.equal(out.code, 'sh600519');
    t.equal(out.items.length, 2);
    t.equal(out.items[1].close, 102);
    t.equal(Math.round(out.items[1].percent * 100) / 100, 2);
  });

  QUnit.test('parseEastmoneyTrends filters rows by selected date', (t) => {
    const out = parseEastmoneyTrends({
      data: {
        code: '600519',
        market: 1,
        name: '贵州茅台',
        preClose: 100,
        trends: [
          '2026-06-04 09:30,100,101,102,99,10,101000,100.5',
          '2026-06-05 09:30,100,102,102,99,10,102000,101'
        ]
      }
    }, { date: '2026-06-05' });
    t.equal(out.items.length, 1);
    t.equal(out.items[0].close, 102);
  });
});

QUnit.module('api.buildSinaFutureUrl', () => {
  QUnit.test('single future code', (t) => {
    t.equal(buildSinaFutureUrl('nf2105'), '/api/sina/list=nf2105');
  });
  QUnit.test('multiple futures', (t) => {
    t.equal(
      buildSinaFutureUrl(['nf2105', 'nfrb2410']),
      '/api/sina/list=nf2105,nfrb2410'
    );
  });
  QUnit.test('filters non-future codes', (t) => {
    t.equal(buildSinaFutureUrl(['sh600519', 'nf2105']), '/api/sina/list=nf2105');
  });
  QUnit.test('null for empty', (t) => {
    t.equal(buildSinaFutureUrl([]), null);
    t.equal(buildSinaFutureUrl(null), null);
  });
});

QUnit.module('api.splitCodes', () => {
  QUnit.test('separates stocks and futures', (t) => {
    const r = splitCodes(['sh600519', 'nf2105', 'sz000001', 'bj830799']);
    t.deepEqual(r.stocks, ['sh600519', 'sz000001', 'bj830799']);
    t.deepEqual(r.futures, ['nf2105']);
  });
  QUnit.test('ignores invalid codes', (t) => {
    const r = splitCodes(['garbage', '', null, 'sh600519']);
    t.deepEqual(r.stocks, ['sh600519']);
    t.deepEqual(r.futures, []);
  });
  QUnit.test('accepts single string', (t) => {
    t.deepEqual(splitCodes('sh600519').stocks, ['sh600519']);
  });
});

// Stock intraday and K-line come only from the server's /api/cache/* routes.
function serverEnvelope(data, extra = {}) {
  return { ok: true, source: 'network', stale: false, generatedAt: 1_700_000_000_000, ttlMs: 10_000, data, ...extra };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

QUnit.module('api.fetchIntraday (server only)', (hooks) => {
  let originalFetch;
  hooks.beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  hooks.afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  QUnit.test('asks /api/cache/intraday and unwraps the envelope', async (t) => {
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return jsonResponse(serverEnvelope(
        { code: 'sh600000', name: '浦发银行', source: 'tencent-5day', preClose: 10, items: [{ time: 1, close: 10.1 }] },
        { source: 'stale', stale: true, upstreamError: 'HTTP 502' }
      ));
    };
    const out = await fetchIntraday('sh600000', {
      date: '2026-06-04',
      name: '浦发银行',
      prevClose: 10,
      allowLatestTickSource: false
    });
    t.equal(seen.length, 1, 'one request, no browser-side fallback');
    const url = new URL(seen[0], 'http://local');
    t.equal(url.pathname, '/api/cache/intraday');
    t.equal(url.searchParams.get('code'), 'sh600000');
    t.equal(url.searchParams.get('date'), '2026-06-04');
    t.equal(url.searchParams.get('prevClose'), '10');
    t.equal(url.searchParams.get('allowLatestTickSource'), '0');
    t.equal(out.source, 'tencent-5day');
    t.equal(out.items.length, 1);
    t.true(out.stale);
    t.equal(out.cacheSource, 'stale');
    t.equal(out.generatedAt, 1_700_000_000_000);
    t.equal(out.upstreamError, 'HTTP 502');
  });

  QUnit.test('a server failure is reported as is, with no upstream retry', async (t) => {
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return jsonResponse({ ok: false, error: '分时数据源全部失败: tencent-5day: HTTP 502' }, 502);
    };
    await t.rejects(fetchIntraday('sh600000', { date: '2026-06-04' }), /分时数据源全部失败/);
    t.equal(seen.length, 1);
  });
});

QUnit.module('api.fetchKline (server only)', (hooks) => {
  let originalFetch;
  let mock;
  hooks.beforeEach(() => {
    mock = createMockStorage();
    setStorageAdapter(mock);
    klineCacheClear();
    clearKlineRevalidateThrottle();
    originalFetch = globalThis.fetch;
  });
  hooks.afterEach(() => {
    globalThis.fetch = originalFetch;
    klineCacheClear();
    clearKlineRevalidateThrottle();
    setStorageAdapter(null);
  });

  const bars = [{ time: '2024-03-15', open: 1808, high: 1860, low: 1800, close: 1850, volume: 12500 }];

  QUnit.test('returns null without calling fetch when code is invalid', async (t) => {
    let called = false;
    globalThis.fetch = () => {
      called = true;
      return Promise.reject(new Error('should not be called'));
    };
    const result = await fetchKline('invalid');
    t.equal(result, null);
    t.false(called);
  });

  QUnit.test('returns null without calling fetch when period is invalid', async (t) => {
    let called = false;
    globalThis.fetch = () => {
      called = true;
      return Promise.reject(new Error('should not be called'));
    };
    const result = await fetchKline('sh600519', { period: 'bogus' });
    t.equal(result, null);
    t.false(called);
  });

  QUnit.test('asks /api/cache/kline and unwraps the envelope', async (t) => {
    let capturedUrl = null;
    globalThis.fetch = async (url) => {
      capturedUrl = new URL(String(url), 'http://local');
      return jsonResponse(serverEnvelope({ code: 'sh600519', name: '贵州茅台', items: bars,
        coverage: { requiredDate: '2024-03-15', lastBarDate: '2024-03-15', gap: false, sources: ['eastmoney'] } }));
    };
    const out = await fetchKline('sh600519', { period: '1d' });
    t.equal(capturedUrl.pathname, '/api/cache/kline');
    t.equal(capturedUrl.searchParams.get('code'), 'sh600519');
    t.equal(capturedUrl.searchParams.get('period'), '1d');
    t.false(capturedUrl.searchParams.has('force'));
    t.equal(out.items[0].close, 1850);
    t.false(out.stale);
    t.equal(out.coverage.gap, false);
  });

  QUnit.test('a forced reload asks the server to bypass its cache', async (t) => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(new URL(String(url), 'http://local'));
      return jsonResponse(serverEnvelope({ code: 'sh600519', items: bars }));
    };
    await fetchKline('sh600519', { period: '1d', forceRefresh: true });
    t.equal(urls[0].searchParams.get('force'), '1');
  });

  QUnit.test('a server failure is reported with its message', async (t) => {
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return jsonResponse({ ok: false, error: 'Eastmoney kline breaker open' }, 502);
    };
    await t.rejects(fetchKline('sh600519', { period: '1d' }), /breaker open/);
    t.equal(seen.length, 1, 'no browser-side upstream fallback');
  });

  QUnit.test('a stale server answer is shown but not kept in the browser cache', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return jsonResponse(serverEnvelope({ code: 'sh600519', items: bars }, { source: 'stale', stale: true }));
    };
    const first = await fetchKline('sh600519', { period: '1d' });
    t.true(first.stale);
    await fetchKline('sh600519', { period: '1d' });
    t.equal(calls, 2, 'the second call asks the server again');
  });
});

// =====================================================================
// Phase 8: klineCache integration + in-flight dedup + SWR (api.fetchKline)
// =====================================================================
QUnit.module('api.fetchKline (Phase 8 cache + dedup + SWR)', (hooks) => {
  let originalFetch;
  let mock;
  hooks.beforeEach(() => {
    mock = createMockStorage();
    setStorageAdapter(mock);
    klineCacheClear();
    clearKlineRevalidateThrottle();
    originalFetch = globalThis.fetch;
  });
  hooks.afterEach(() => {
    globalThis.fetch = originalFetch;
    klineCacheClear();
    clearKlineRevalidateThrottle();
    setStorageAdapter(null);
  });

  function makeKlineResponse(n = 30) {
    return serverEnvelope({
      code: 'sh600519',
      name: '贵州茅台',
      items: Array.from({ length: n }, (_, i) => {
        const day = String((i % 28) + 1).padStart(2, '0');
        const month = String(Math.floor(i / 28) + 1).padStart(2, '0');
        return { time: `2024-${month}-${day}`, open: 100, high: 102, low: 99, close: 101, volume: 1000 };
      })
    }, { generatedAt: Date.now() });
  }

  QUnit.test('in-flight dedup: same code+period called concurrently → 1 fetch', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 50));
      return {
        ok: true,
        status: 200,
        json: async () => makeKlineResponse(30)
      };
    };
    const [a, b, c] = await Promise.all([
      fetchKline('sh600519', { period: '1d' }),
      fetchKline('sh600519', { period: '1d' }),
      fetchKline('sh600519', { period: '1d' })
    ]);
    t.equal(calls, 1, 'only 1 fetch was made');
    t.equal(a.items.length, 30);
    t.equal(b.items.length, 30);
    t.equal(c.items.length, 30);
  });

  QUnit.test('separate code+period maintain separate dedup slots', async (t) => {
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      if (url.includes('sh600519') && url.includes('period=1d')) {
        return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
      }
      if (url.includes('sh600519') && url.includes('period=5m')) {
        return { ok: true, status: 200, json: async () => makeKlineResponse(60) };
      }
      if (url.includes('sz000001')) {
        return { ok: true, status: 200, json: async () => makeKlineResponse(40) };
      }
      return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
    };
    await Promise.all([
      fetchKline('sh600519', { period: '1d' }),
      fetchKline('sh600519', { period: '1d' }),
      fetchKline('sh600519', { period: '5m' }),
      fetchKline('sz000001', { period: '1d' })
    ]);
    t.equal(calls, 3, '3 unique fetches (same code+period deduped)');
  });

  QUnit.test('in-flight dedup: caller signal abort does not cancel underlying fetch for others', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 50));
      return {
        ok: true,
        status: 200,
        json: async () => makeKlineResponse(30)
      };
    };
    const controller = new AbortController();
    const p1 = fetchKline('sh600519', { period: '1d', signal: controller.signal });
    const p2 = fetchKline('sh600519', { period: '1d' });

    controller.abort();

    let p1Error = null;
    try {
      await p1;
    } catch (e) {
      p1Error = e;
    }
    t.ok(p1Error && p1Error.name === 'AbortError', 'caller 1 receives AbortError');

    const result2 = await p2;
    t.ok(result2 && result2.items.length === 30, 'caller 2 succeeds with data');
    t.equal(calls, 1, 'underlying fetch executed once and succeeded');
  });

  QUnit.test('cache hit: second call uses cache, no new fetch', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
    };
    const a = await fetchKline('sh600519', { period: '1d' });
    const b = await fetchKline('sh600519', { period: '1d' });
    t.equal(calls, 1, 'only first call fetched');
    t.equal(a.items.length, b.items.length, 'same data from cache');
  });

  QUnit.test('noCache option: skips klineCache', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
    };
    await fetchKline('sh600519', { period: '1d' });
    await fetchKline('sh600519', { period: '1d', noCache: true });
    t.equal(calls, 2, 'noCache forces a new fetch');
  });

  QUnit.test('forceRefresh option: skips klineCache', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
    };
    await fetchKline('sh600519', { period: '1d' });
    await fetchKline('sh600519', { period: '1d', forceRefresh: true });
    t.equal(calls, 2, 'forceRefresh forces a new fetch');
  });

  QUnit.test('SWR: cache hit triggers background revalidate', async (t) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => makeKlineResponse(30) };
    };
    // First call: cache miss → fetch + cache
    const first = await fetchKline('sh600519', { period: '1d' });
    t.equal(calls, 1);
    // Second call: cache hit → returns immediately + revalidates in background
    const startCalls = calls;
    const second = await fetchKline('sh600519', { period: '1d' });
    t.equal(calls, startCalls, 'second call did not block-fetch');
    t.equal(first.items.length, second.items.length, 'same data');
    // Wait for background revalidate
    await new Promise(r => setTimeout(r, 50));
    t.ok(calls > startCalls, `background revalidate happened: calls=${calls}`);
  });

  QUnit.test('onKlineUpdated fires when cache is updated', async (t) => {
    const events = [];
    const off = onKlineUpdated((code, period, data) => {
      events.push({ code, period, items: data.items.length });
    });
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => makeKlineResponse(45)
    });
    await fetchKline('sh600519', { period: '1d' });
    // emitKlineUpdated is called after cache write
    await new Promise(r => setTimeout(r, 30));
    t.ok(events.length >= 1, `events fired: ${events.length}`);
    t.equal(events[0].code, 'sh600519');
    t.equal(events[0].items, 45);
    off();
  });

  QUnit.test('onKlineUpdated unsubscribe stops further events', async (t) => {
    const events = [];
    const off = onKlineUpdated((code) => events.push(code));
    off();
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => makeKlineResponse(30) });
    await fetchKline('sh999999', { period: '1d' });
    await new Promise(r => setTimeout(r, 30));
    t.equal(events.length, 0, 'no events after unsubscribe');
  });
});

QUnit.module('api.fetchQuotes envelope', (hooks) => {
  let originalFetch;
  hooks.beforeEach(() => { originalFetch = globalThis.fetch; });
  hooks.afterEach(() => { globalThis.fetch = originalFetch; });

  // Tencent returns only sh600000; the eastmoney fallback for the missing code fails.
  function stubPartialBatch() {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('/api/tencent/')) {
        const row = 'v_sh600000="1~浦发银行~sh600000~10.50~9.00~9.50~200~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20260910100000~1.50~16.67~10.60~9.40~0/200/4000~"';
        return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(row).buffer };
      }
      return { ok: false, status: 502, json: async () => ({}) };
    };
  }

  QUnit.test('answer is a plain envelope, not an array carrying its own properties', async (t) => {
    stubPartialBatch();
    const res = await fetchQuotes(['sh600000', 'sh600001']);
    t.false(Array.isArray(res), 'an array with extra properties is ambiguous for callers');
    t.equal(res.quotes.length, 1);
    t.equal(res.quotes[0].code, 'sh600000');
    t.equal(res.quotes[0].price, 10.5);
    t.equal(typeof res.asOf, 'number');
    t.equal(res.source, 'aggregated');
    // A self-referencing envelope would explode on JSON.stringify / structuredClone.
    t.equal(JSON.stringify(res).includes('"quotes"'), true, 'envelope survives serialization');
  });

  QUnit.test('a code that produced no quote is reported in failedCodes', async (t) => {
    stubPartialBatch();
    const res = await fetchQuotes(['sh600000', 'sh600001']);
    t.deepEqual(res.failedCodes, ['sh600001'], 'missing code is named, not silently dropped');
  });

  QUnit.test('a fully successful batch reports no failures', async (t) => {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('/api/tencent/')) {
        const row = 'v_sh600000="1~浦发银行~sh600000~10.50~9.00~9.50~200~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20260910100000~1.50~16.67~10.60~9.40~0/200/4000~"';
        return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(row).buffer };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const res = await fetchQuotes(['sh600000']);
    t.deepEqual(res.failedCodes, []);
    t.equal(res.quotes.length, 1);
  });

  QUnit.test('every provider failing still rejects instead of resolving empty', async (t) => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    await t.rejects(fetchQuotes(['sh600000']), /行情数据源全部失败/);
  });
});
