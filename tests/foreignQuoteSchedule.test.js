import { _internal, limitUpCtrl } from '../src/js/app.js';
import { createVoiceController } from '../src/js/controllers/voiceController.js';

QUnit.module('Shared quote polling uses the monitored market session', hooks => {
  const RealDate = Date;
  let clockMs, oldFetch, oldSetInterval, oldClearInterval, previous, previousRoot;
  const intervals = new Map();
  const { state, monitorCtrl, applyDataRefreshSchedule } = _internal();
  const hk = 'hk00700', us = 'usAAPL', cn = 'sh600519';
  const settings = { enabled: true, interval: 5000, skipUnchanged: false,
    smartSchedule: { enabled: true }, fields: { name: false, price: true, percent: false } };
  hooks.beforeEach(() => {
    oldFetch = globalThis.fetch;
    oldSetInterval = globalThis.setInterval;
    oldClearInterval = globalThis.clearInterval;
    previousRoot = limitUpCtrl.getRootEl();
    const keys = ['watchList', 'subscribed', 'quotes', 'tradingDates', 'refreshInterval', 'autoRefreshEnabled',
      'autoRefreshPausedBySchedule', 'dataLastSession', 'lastUpdate', 'lastEffectiveAt', 'failedCodes',
      'loading', 'error', 'expandedCodes', 'momentum', 'limitUp'];
    previous = Object.fromEntries(keys.map(k => [k, state[k]]));
    globalThis.Date = class FixedDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [clockMs])); }
      static now() { return clockMs; }
    };
    let seq = 0;
    globalThis.setInterval = (fn, ms) => { const id = ++seq; intervals.set(id, { fn, ms }); return id; };
    globalThis.clearInterval = id => intervals.delete(id);
    state.limitUp = { ...state.limitUp, expandedCodes: new Set(), items: [], timer: null,
      autoRefreshEnabled: true, autoRefreshPausedBySchedule: false };
    state.momentum = { ...state.momentum, expandedCodes: new Set(), items: [] };
    Object.assign(state, { watchList: [], subscribed: new Set(), quotes: new Map(), expandedCodes: new Set(),
      autoRefreshEnabled: true, autoRefreshPausedBySchedule: false, refreshInterval: 5000,
      loading: false, error: null, failedCodes: [] });
    limitUpCtrl.setRootEl(null);
  });
  hooks.afterEach(() => {
    monitorCtrl.stop();
    limitUpCtrl.stopTimer({ abort: false });
    limitUpCtrl.setRootEl(previousRoot);
    Object.assign(state, previous);
    intervals.clear();
    globalThis.Date = RealDate;
    globalThis.fetch = oldFetch;
    globalThis.setInterval = oldSetInterval;
    globalThis.clearInterval = oldClearInterval;
  });
  const at = iso => { clockMs = Date.parse(iso); state.tradingDates = ['2026-06-22', '2026-12-21', '2026-12-24', '2026-12-25', '2026-09-09']; };
  const quoteStub = (code, price) => {
    const fields = Array(52).fill('');
    [fields[1], fields[2], fields[3], fields[4], fields[5], fields[6]] = ['fixture', code.slice(2), price, 100, 100, 10];
    return 'v_' + (code.startsWith('hk') ? 'r_' + code : code) + '="' + fields.join('~') + '";';
  };

  QUnit.test('HK gaps and winter/summer US lunch keep actual quote and automatic speech timers aligned', async t => {
    for (const [iso, code, allowed] of [
      ['2026-09-09T10:00:00+08:00', cn, true],
      ['2026-09-09T10:00:00+08:00', hk, true],
      ['2026-09-09T11:45:00+08:00', hk, true],
      ['2026-09-09T15:30:00+08:00', hk, true],
      ['2026-06-22T12:00:00-04:00', us, true],
      ['2026-12-21T12:00:00-05:00', us, true],
      ['2026-09-09T12:15:00+08:00', hk, false],
      ['2026-09-09T15:30:00+08:00', cn, false],
      ['2026-12-25T12:00:00-05:00', us, false],
      ['2026-12-24T13:10:00-05:00', us, false],
      ['2026-12-24T12:10:00+08:00', hk, false]
    ]) {
      at(iso);
      monitorCtrl.stopTimer();
      state.autoRefreshPausedBySchedule = false;
      state.watchList = [code];
      state.subscribed = new Set([code]);
      state.quotes = new Map();
      let requests = 0, price = 100;
      const spoken = [];
      globalThis.fetch = async url => {
        if (String(url).includes('/api/tencent/')) {
          requests++;
          return new Response(quoteStub(code, price));
        }
        throw new Error('unexpected fixture request: ' + url);
      };
      const voice = createVoiceController({ getSettings: () => ({ ...settings }), saveSettings() {},
        getCodes: () => state.subscribed, getQuotes: () => state.quotes, getTradingDates: () => state.tradingDates,
        speech: { supported: () => true, speak: text => spoken.push(text), cancel() {} },
        createWorker: () => { throw new Error('fixture timer adapter'); } });
      try {
        await monitorCtrl.refresh();
        applyDataRefreshSchedule();
        const beforeVoice = new Set(intervals.keys());
        const decide = voice.applySchedule();
        const voiceEntry = [...intervals].find(([id]) => !beforeVoice.has(id))?.[1];
        const desc = code + ' ' + iso;
        t.strictEqual(decide.timerShouldRun, allowed, desc + ' voice policy');
        t.strictEqual(!!voiceEntry, allowed, desc + ' actual voice timer');
        t.strictEqual(monitorCtrl.inspect().pollTimerAlive, allowed, desc + ' shared quote timer');
        voiceEntry?.fn();
        price = 105;
        const entry = intervals.get(monitorCtrl.inspect().pollTimerId);
        if (entry) await entry.fn();
        voiceEntry?.fn();
        t.strictEqual(requests, allowed ? 2 : 1, desc + ' actual network calls');
        t.strictEqual(state.quotes.get(code)?.price, allowed ? 105 : 100, desc + ' cache price');
        if (allowed) {
          t.true(spoken[0]?.includes('100.00'), desc + ' first spoken price');
          t.true(spoken[1]?.includes('105.00'), desc + ' refreshed spoken price');
        } else t.deepEqual(spoken, [], desc + ' schedule keeps voice silent');
      } finally { voice.stop(); monitorCtrl.stopTimer(); }
    }
  });

  QUnit.test('do not start unmonitored overseas sessions or an A-share limit-up timer, respect explicit user pause', async t => {
    at('2026-09-09T15:30:00+08:00');
    // Mounting an A-share board must not borrow overseas trading hours.
    limitUpCtrl.setRootEl(document.createElement('div'));
    state.watchList = [cn];
    applyDataRefreshSchedule();
    t.false(monitorCtrl.inspect().pollTimerAlive);
    t.strictEqual(state.limitUp.timer, null);
    t.true(state.limitUp.autoRefreshPausedBySchedule);
    state.watchList = [hk];
    globalThis.fetch = async url => {
      if (String(url).includes('/api/tencent/')) return new Response(quoteStub(hk, 100));
      throw new Error('non-quote request');
    };
    applyDataRefreshSchedule();
    // Let the actual immediate refresh complete after a paused-to-open transition.
    for (let i = 0; i < 20 && monitorCtrl.inspect().inFlight; i++) await new Promise(resolve => setTimeout(resolve, 0));
    t.false(monitorCtrl.inspect().inFlight);
    t.true(monitorCtrl.inspect().pollTimerAlive, 'unsubscribed overseas watchlist still refreshed');
    t.strictEqual(state.limitUp.timer, null, 'mainland board remains paused');
    t.true(state.limitUp.autoRefreshPausedBySchedule);
    const timer = monitorCtrl.inspect().pollTimerId;
    applyDataRefreshSchedule();
    t.strictEqual(monitorCtrl.inspect().pollTimerId, timer, 'no extra timer on repeated check');
    state.autoRefreshEnabled = false;
    applyDataRefreshSchedule();
    t.false(monitorCtrl.inspect().pollTimerAlive, 'explicit pause takes precedence');
  });
});
