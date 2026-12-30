import {
  formatQuoteSpeech,
  formatQuoteSpeechDelta,
  buildQuoteSpeechSegments,
  getDefaultVoiceOpts,
  isSpeechSupported,
  setSpeechAdapter,
  speak,
  cancel,
  MAX_QUEUE_SIZE,
  _internal
} from '../src/js/tts.js';

QUnit.module('tts.formatQuoteSpeech', () => {
  QUnit.test('formats stock quote with name, price (元) and percent', (t) => {
    t.equal(
      formatQuoteSpeech({
        code: 'sh600519',
        name: '贵州茅台',
        price: 1850,
        changePercent: 2.35,
        type: 'stock'
      }),
      '贵州茅台，1850.00 元，涨 2.35'
    );
  });

  QUnit.test('uses 跌 for negative changePercent', (t) => {
    t.equal(
      formatQuoteSpeech({
        code: 'sz000001',
        name: '平安银行',
        price: 14.5,
        changePercent: -1.2,
        type: 'stock'
      }),
      '平安银行,14.50 元,跌 1.20'.replace(/,/g, '，')
    );
  });

  QUnit.test('uses 持平 when changePercent is 0', (t) => {
    t.equal(
      formatQuoteSpeech({
        code: 'sh600036',
        name: '招商银行',
        price: 35,
        changePercent: 0,
        type: 'stock'
      }),
      '招商银行，35.00 元，持平'
    );
  });

  QUnit.test('omits 元 unit for futures', (t) => {
    t.equal(
      formatQuoteSpeech({
        code: 'nf2105',
        name: '螺纹钢',
        price: 5200,
        changePercent: 0.85,
        type: 'future'
      }),
      '螺纹钢，5200.00，涨 0.85'
    );
  });

  QUnit.test('falls back to code when name missing', (t) => {
    t.equal(
      formatQuoteSpeech({ code: 'sh600519', price: 100, changePercent: 1, type: 'stock' }),
      'sh600519，100.00 元，涨 1.00'
    );
  });

  QUnit.test('returns empty string for invalid quote', (t) => {
    t.equal(formatQuoteSpeech(null), '');
    t.equal(formatQuoteSpeech(undefined), '');
    t.equal(formatQuoteSpeech({}), '');
    t.equal(formatQuoteSpeech({ code: 'sh600519' }), '');
    t.equal(formatQuoteSpeech({ price: NaN }), '');
  });

  QUnit.test('unknown percentage omits the trend but a reported zero announces flat', t => {
    const quote = { code: 'sh600519', name: '茅台', price: 100, type: 'stock' };
    for (const missing of [undefined, null, '', ' ', '-', NaN]) {
      const q = { ...quote, changePercent: missing };
      t.equal(formatQuoteSpeech(q), '茅台，100.00 元');
      t.equal(formatQuoteSpeech(q, { name: false, price: false, percent: true }), '');
    }
    for (const zero of [0, '0']) t.equal(formatQuoteSpeech({ ...quote, changePercent: zero }), '茅台，100.00 元，持平');
  });

  QUnit.test('missing percentage cannot overwrite a known dedup baseline', t => {
    const q = { name: 'fixture', price: 103, changePercent: 3 };
    const prior = formatQuoteSpeechDelta(q, null).spoken;
    const gap = formatQuoteSpeechDelta({ ...q, price: 104, changePercent: undefined }, prior);
    t.deepEqual(gap, { text: 'fixture，104.00 元', spoken: { price: '104.00 元' } });
    t.deepEqual(formatQuoteSpeechDelta({ ...q, price: 104 }, { ...prior, ...gap.spoken }), { text: '', spoken: null });
    const initiallyUnknown = formatQuoteSpeechDelta({ ...q, changePercent: undefined }, null);
    t.deepEqual(initiallyUnknown.spoken, { price: '103.00 元' });
    t.deepEqual(formatQuoteSpeechDelta(q, initiallyUnknown.spoken).spoken, { percent: '涨 3.00' });
  });

  QUnit.test('fields={name:false} omits the name segment', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '贵州茅台', price: 1850, changePercent: 2.35, type: 'stock' },
        { name: false }
      ),
      '1850.00 元，涨 2.35'
    );
  });

  QUnit.test('fields={price:false} omits the price segment', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '贵州茅台', price: 1850, changePercent: 2.35, type: 'stock' },
        { price: false }
      ),
      '贵州茅台，涨 2.35'
    );
  });

  QUnit.test('fields={percent:false} omits the trend segment', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '贵州茅台', price: 1850, changePercent: 2.35, type: 'stock' },
        { percent: false }
      ),
      '贵州茅台，1850.00 元'
    );
  });

  QUnit.test('returns empty string when all fields disabled', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '贵州茅台', price: 1850, changePercent: 2.35, type: 'stock' },
        { name: false, price: false, percent: false }
      ),
      ''
    );
  });

  QUnit.test('only-name field outputs just the name', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '贵州茅台', price: 1850, changePercent: 2.35, type: 'stock' },
        { name: true, price: false, percent: false }
      ),
      '贵州茅台'
    );
  });

  QUnit.test('treats truthy fields values as enabled (coerces to boolean)', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        { name: 1, price: 'yes', percent: false }
      ),
      '茅台，100.00 元'
    );
  });

  QUnit.test('honors fieldsOrder when provided (reorders output)', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        null,
        ['percent', 'name', 'price']
      ),
      '涨 1.00，茅台，100.00 元'
    );
  });

  QUnit.test('fieldsOrder respects enabled/disabled fields (filter happens after reorder)', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        { name: true, price: false, percent: true },
        ['percent', 'price', 'name']
      ),
      '涨 1.00，茅台'
    );
  });

  QUnit.test('fieldsOrder falls back to default for invalid input', (t) => {
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        null,
        'bad'
      ),
      '茅台，100.00 元，涨 1.00'
    );
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        null,
        []
      ),
      '茅台，100.00 元，涨 1.00'
    );
    t.equal(
      formatQuoteSpeech(
        { name: '茅台', price: 100, changePercent: 1, type: 'stock' },
        null,
        ['name', 'price']
      ),
      '茅台，100.00 元，涨 1.00'
    );
  });
});

QUnit.module('tts.formatQuoteSpeechDelta / buildQuoteSpeechSegments', () => {
  const quote = { code: 'sz000001', name: '平安银行', price: 12.34, changePercent: 2.35, type: 'stock' };
  const moved = { ...quote, price: 12.5, changePercent: 2.5 };

  QUnit.test('first broadcast (no memory) speaks everything and returns memory', (t) => {
    const r = formatQuoteSpeechDelta(quote, null);
    t.equal(r.text, '平安银行，12.34 元，涨 2.35');
    t.deepEqual(r.spoken, { price: '12.34 元', percent: '涨 2.35' });
  });

  QUnit.test('unchanged values are skipped entirely', (t) => {
    const first = formatQuoteSpeechDelta(quote, null);
    const r = formatQuoteSpeechDelta(quote, first.spoken);
    t.equal(r.text, '');
    t.equal(r.spoken, null);
  });

  QUnit.test('changed price only speaks price segment (name kept)', (t) => {
    const first = formatQuoteSpeechDelta(quote, null);
    const r = formatQuoteSpeechDelta({ ...quote, price: 12.4 }, first.spoken);
    t.equal(r.text, '平安银行，12.40 元');
    t.deepEqual(r.spoken, { price: '12.40 元' });
    t.equal(r.spoken.percent, undefined, 'percent memory untouched');
  });

  QUnit.test('changed percent only speaks percent segment (name kept)', (t) => {
    const first = formatQuoteSpeechDelta(quote, null);
    const r = formatQuoteSpeechDelta({ ...quote, changePercent: 2.4 }, first.spoken);
    t.equal(r.text, '平安银行，涨 2.40');
    t.deepEqual(r.spoken, { percent: '涨 2.40' });
  });

  QUnit.test('recovers after a skip: change detected vs last spoken values', (t) => {
    const first = formatQuoteSpeechDelta(quote, null);
    t.equal(formatQuoteSpeechDelta(quote, first.spoken).text, '');
    const r = formatQuoteSpeechDelta(moved, first.spoken);
    t.equal(r.text, '平安银行，12.50 元，涨 2.50');
  });

  QUnit.test('disabled fields neither spoken nor tracked', (t) => {
    const r1 = formatQuoteSpeechDelta(quote, null, { price: false });
    t.equal(r1.text, '平安银行，涨 2.35');
    t.deepEqual(r1.spoken, { percent: '涨 2.35' });
    // Price moved while price field is off: nothing spoken.
    const r2 = formatQuoteSpeechDelta({ ...quote, price: 13 }, r1.spoken, { price: false });
    t.equal(r2.text, '');
  });

  QUnit.test('respects fieldsOrder', (t) => {
    const r = formatQuoteSpeechDelta(quote, null, null, ['percent', 'name', 'price']);
    t.equal(r.text, '涨 2.35，平安银行，12.34 元');
  });

  QUnit.test('invalid quotes return empty result', (t) => {
    t.equal(formatQuoteSpeechDelta(null, null).text, '');
    t.equal(formatQuoteSpeechDelta({}, null).text, '');
    t.equal(formatQuoteSpeechDelta({ price: NaN, name: 'x' }, null).text, '');
  });

  QUnit.test('buildQuoteSpeechSegments exposes formatted values', (t) => {
    t.deepEqual(buildQuoteSpeechSegments(quote), { name: '平安银行', price: '12.34 元', percent: '涨 2.35' });
    t.equal(buildQuoteSpeechSegments(null), null);
    t.equal(buildQuoteSpeechSegments({}), null);
  });
});

QUnit.module('tts.getDefaultVoiceOpts', () => {
  QUnit.test('returns sensible defaults', (t) => {
    const o = getDefaultVoiceOpts();
    t.equal(o.lang, 'zh-CN');
    t.equal(o.rate, 1);
    t.equal(o.pitch, 1);
    t.equal(o.volume, 1);
  });

  QUnit.test('returns a fresh object each call (not frozen reference)', (t) => {
    const a = getDefaultVoiceOpts();
    const b = getDefaultVoiceOpts();
    t.notStrictEqual(a, b);
    a.volume = 0.5;
    t.equal(b.volume, 1);
  });
});

QUnit.module('tts.isSpeechSupported', (hooks) => {
  hooks.afterEach(() => setSpeechAdapter(null));

  QUnit.test('returns true when adapter provided', (t) => {
    setSpeechAdapter({ speak() {}, cancel() {} });
    t.true(isSpeechSupported());
  });

  QUnit.test('returns false when no adapter and no global speechSynthesis', (t) => {
    setSpeechAdapter(null);
    // jsdom usually lacks speechSynthesis; this assertion holds for our test env.
    if (typeof globalThis !== 'undefined' && globalThis.speechSynthesis) {
      t.true(isSpeechSupported(), 'env exposes speechSynthesis');
    } else {
      t.false(isSpeechSupported());
    }
  });
});

QUnit.module('tts.speak/cancel', (hooks) => {
  let adapter;
  hooks.beforeEach(() => {
    adapter = createMockSynth();
    setSpeechAdapter(adapter);
  });
  hooks.afterEach(() => {
    cancel();
    setSpeechAdapter(null);
  });

  QUnit.test('speak forwards text to adapter as SpeechSynthesisUtterance-like object', (t) => {
    speak('你好');
    t.equal(adapter.calls.length, 1);
    t.equal(adapter.calls[0].text, '你好');
    t.equal(adapter.calls[0].lang, 'zh-CN');
  });

  QUnit.test('speak applies user opts (rate/pitch/volume/lang)', (t) => {
    speak('hi', { rate: 1.5, pitch: 0.8, volume: 0.5, lang: 'en-US' });
    const u = adapter.calls[0];
    t.equal(u.rate, 1.5);
    t.equal(u.pitch, 0.8);
    t.equal(u.volume, 0.5);
    t.equal(u.lang, 'en-US');
  });

  QUnit.test('speak ignores empty/whitespace text silently', (t) => {
    speak('');
    speak('   ');
    speak(null);
    speak(undefined);
    t.equal(adapter.calls.length, 0);
  });

  QUnit.test('cancel calls adapter.cancel and clears internal queue', (t) => {
    speak('a');
    speak('b');
    cancel();
    t.equal(adapter.cancelCount, 1);
    t.deepEqual(_internal().queue, []);
  });

  QUnit.test('speak no-op when no adapter and no global speechSynthesis', (t) => {
    setSpeechAdapter(null);
    speak('hello');
    t.equal(adapter.calls.length, 0);
  });

  QUnit.test('queue tracks pending utterances', (t) => {
    speak('first');
    speak('second');
    t.equal(_internal().queue.length, 2);
  });

  QUnit.test('waiting alerts coalesce only with alerts; waiting quotes only with quotes', (t) => {
    const events = [];
    const add = (text, code, priority) => speak(text, {
      code, priority, onSpoken: reason => events.push([text, reason])
    });
    add('active', 'X');
    add('other quote', 'C');
    add('first quote', 'X');
    add('first alert', 'X', 'high');
    add('latest quote', 'X');
    add('latest alert', 'X', 'high');
    t.deepEqual(events, [['first quote', 'replaced'], ['first alert', 'replaced']]);
    // Four user-visible deliveries; the current X was never displaced.
    for (let i = 0; i < 4; i++) adapter.calls[i]?.onend();
    t.deepEqual(adapter.calls.map(u => u.text), ['active', 'latest alert', 'other quote', 'latest quote']);
    t.deepEqual(events.slice(2), adapter.calls.map(u => [u.text, 'end']));
  });

  QUnit.test('expired alerts and invalidated quotes keep separate terminal callbacks', (t) => {
    const events = [];
    const opts = key => ({ code: 'X', onSpoken: reason => events.push([key, reason]) });
    speak('active');
    speak('expired', { ...opts('alert'), priority: 'high', expiresAt: Date.now() - 1 });
    speak('stale', { ...opts('quote'), canSpeak: () => false });
    speak('other', { code: 'other' });
    adapter.calls[0].onend();
    t.deepEqual(events, [['alert', 'expired'], ['quote', 'invalidated']]);
    t.deepEqual(adapter.calls.map(u => u.text), ['active', 'other']);
    speak('pending alert', { ...opts('later alert'), priority: 'high' });
    speak('pending quote', opts('later quote'));
    cancel();
    t.deepEqual(events.slice(2), [['later alert', 'canceled'], ['later quote', 'canceled']]);
  });

  QUnit.test('a regular arrival cannot evict a full queue of waiting alerts', (t) => {
    const events = [];
    speak('active');
    for (let i = 1; i < MAX_QUEUE_SIZE; i++) speak('alert ' + i, { code: 'A' + i, priority: 'high' });
    for (const code of ['A1', 'different']) {
      speak('quote ' + code, { code, onSpoken: reason => events.push([code, reason]) });
    }
    t.deepEqual(events, [['A1', 'dropped'], ['different', 'dropped']]);
    for (let i = 0; i < MAX_QUEUE_SIZE; i++) adapter.calls[i]?.onend();
    t.deepEqual(adapter.calls.map(u => u.text), ['active',
      ...Array.from({ length: MAX_QUEUE_SIZE - 1 }, (_, i) => 'alert ' + (MAX_QUEUE_SIZE - 1 - i))]);
  });

  QUnit.test('canceling broadcasts preserves current alert, removes waiting broadcasts and leaves alert TTL intact', (t) => {
    const events = [];
    const add = (text, priority, more = {}) => speak(text, {
      priority, onSpoken: reason => events.push([text, reason]), ...more
    });
    add('active alert', 'high');
    add('ordinary');
    add('expired alert', 'high', { expiresAt: Date.now() - 1 });
    add('waiting alert', 'high');
    cancel('normal');
    t.equal(adapter.cancelCount, 0, 'native speech still owns the active alert');
    t.true(_internal().hasSafetyTimer());
    t.deepEqual(events, [['ordinary', 'canceled']]);
    adapter.calls[0].onend();
    adapter.calls[1].onend();
    t.deepEqual(adapter.calls.map(x => x.text), ['active alert', 'waiting alert']);
    t.deepEqual(events.slice(1), [['active alert', 'end'], ['waiting alert', 'end'], ['expired alert', 'expired']]);
  });

  QUnit.test('canceling an active broadcast immediately pumps a waiting alert and ignores late native events', (t) => {
    const events = [];
    const add = (text, priority) => speak(text, { priority, onSpoken: reason => events.push([text, reason]) });
    add('active quote');
    add('waiting quote');
    add('waiting alert', 'high');
    const old = adapter.calls[0];
    adapter.cancel = () => { adapter.cancelCount++; old.onerror(); };
    cancel('normal');
    t.equal(adapter.cancelCount, 1);
    t.deepEqual(adapter.calls.map(x => x.text), ['active quote', 'waiting alert']);
    t.deepEqual(events, [['active quote', 'canceled'], ['waiting quote', 'canceled']]);
    old.onend();
    old.onerror();
    t.true(_internal().hasSafetyTimer());
    adapter.calls[1]?.onend();
    t.deepEqual(events.slice(2), [['waiting alert', 'end']]);
  });

  QUnit.test('turning off alerts removes waiting alerts without stopping the quote already playing', (t) => {
    const events = [];
    const add = (text, priority) => speak(text, { code: 'B', priority, onSpoken: reason => events.push([text, reason]) });
    add('active quote');
    add('waiting quote');
    add('waiting alert', 'high');
    cancel('high');
    t.equal(adapter.cancelCount, 0);
    t.deepEqual(events, [['waiting alert', 'canceled']]);
    adapter.calls[0].onend();
    adapter.calls[1]?.onend();
    t.deepEqual(adapter.calls.map(x => x.text), ['active quote', 'waiting quote']);
  });

  QUnit.test('canceling an active alert leaves ordinary waiters and default cancellation still clears everything', (t) => {
    const events = [];
    const add = (text, priority) => speak(text, { priority, onSpoken: reason => events.push([text, reason]) });
    add('active alert', 'high');
    add('waiting alert', 'high');
    add('waiting quote');
    cancel('high');
    t.equal(adapter.cancelCount, 1);
    t.deepEqual(events, [['active alert', 'canceled'], ['waiting alert', 'canceled']]);
    t.deepEqual(adapter.calls.map(x => x.text), ['active alert', 'waiting quote']);
    add('fresh alert', 'high');
    cancel();
    t.equal(adapter.cancelCount, 2);
    t.deepEqual(events.slice(2), [['waiting quote', 'canceled'], ['fresh alert', 'canceled']]);
    t.deepEqual(_internal().queue, []);
    t.false(_internal().hasSafetyTimer());
  });

  QUnit.test('subscription cancellation removes both kinds for missing codes atomically, retaining other speech', t => {
    const events = [];
    const add = (text, code, priority) => speak(text, { code, priority, onSpoken: reason => events.push([text, reason]) });
    add('current B', 'B');
    add('quote A', 'A');
    add('quote C', 'C');
    add('alert A', 'A', 'high');
    add('alert C', 'C', 'high');
    add('alert B', 'B', 'high');
    add('uncoded');
    cancel('all', item => item.code && item.code !== 'B');
    t.equal(adapter.cancelCount, 0);
    t.deepEqual(events, [['alert C', 'canceled'], ['alert A', 'canceled'], ['quote A', 'canceled'], ['quote C', 'canceled']]);
    for (let i = 0; i < 3; i++) adapter.calls[i]?.onend();
    t.deepEqual(adapter.calls.map(u => u.text), ['current B', 'alert B', 'uncoded']);
    t.deepEqual(events.slice(4), [['current B', 'end'], ['alert B', 'end'], ['uncoded', 'end']]);
  });

  QUnit.test('removing the active symbol stops only it and ignores the canceled completion after resubscribe', t => {
    const events = [];
    const add = (text, code, priority) => speak(text, { code, priority, onSpoken: reason => events.push([text, reason]) });
    add('current A', 'A');
    add('alert A', 'A', 'high');
    add('quote B', 'B');
    const old = adapter.calls[0];
    adapter.cancel = () => { adapter.cancelCount++; old.onerror(); };
    cancel('all', item => item.code === 'A');
    t.equal(adapter.cancelCount, 1);
    t.deepEqual(adapter.calls.map(u => u.text), ['current A', 'quote B']);
    add('fresh A', 'A');
    old.onend();
    old.onerror();
    adapter.calls[1]?.onend();
    adapter.calls[2]?.onend();
    t.deepEqual(adapter.calls.map(u => u.text), ['current A', 'quote B', 'fresh A']);
    t.deepEqual(events, [['current A', 'canceled'], ['alert A', 'canceled'], ['quote B', 'end'], ['fresh A', 'end']]);
  });

  QUnit.test('queue does not exceed MAX_QUEUE_SIZE under heavy load', (t) => {
    cancel();
    for (let i = 0; i < 70; i++) {
      speak(`utterance-${i}`);
    }
    t.equal(_internal().queue.length, MAX_QUEUE_SIZE);
    t.equal(_internal().queue[_internal().queue.length - 1].text, 'utterance-69');
  });
});

function createMockSynth() {
  const m = {
    calls: [],
    cancelCount: 0,
    speak(u) {
      m.calls.push(u);
    },
    cancel() {
      m.cancelCount++;
    }
  };
  return m;
}
