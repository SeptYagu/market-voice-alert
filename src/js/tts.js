import { knownQuotePercent } from './services/quoteMath.js';

let _adapter = null;
const _queue = [];

export function setSpeechAdapter(adapter) {
  _adapter = adapter || null;
}

function _synth() {
  if (_adapter) return _adapter;
  if (typeof globalThis !== 'undefined' && globalThis.speechSynthesis) {
    return globalThis.speechSynthesis;
  }
  return null;
}

export function isSpeechSupported() {
  return _synth() !== null;
}

export function getDefaultVoiceOpts() {
  return { lang: 'zh-CN', rate: 1, pitch: 1, volume: 1 };
}

function _createUtterance(text, opts) {
  // Prefer native SpeechSynthesisUtterance; fall back to plain object (tests / no-DOM env).
  if (typeof globalThis !== 'undefined' && typeof globalThis.SpeechSynthesisUtterance === 'function') {
    const u = new globalThis.SpeechSynthesisUtterance(text);
    u.lang = opts.lang;
    u.rate = opts.rate;
    u.pitch = opts.pitch;
    u.volume = opts.volume;
    return u;
  }
  return { text, lang: opts.lang, rate: opts.rate, pitch: opts.pitch, volume: opts.volume };
}

export const MAX_QUEUE_SIZE = 50;

let _currentUtterance = null;
let _safetyTimer = null;
let _finishCurrent = null;

// Every terminal path (played / failed / timed out / expired / replaced / dropped /
// cancelled) notifies the caller exactly once, so a listener can never be left
// believing an utterance is still pending. Listener errors never break the queue.
function _notify(item, reason) {
  if (item && typeof item.onSpoken === 'function') {
    try { item.onSpoken(reason); } catch { /* ignore */ }
  }
}

function _pump() {
  if (_currentUtterance !== null) return;
  const synth = _synth();
  if (!synth || !_queue.length) return;

  const now = Date.now();
  while (_queue.length) {
    const next = _queue[0];
    if (next.expiresAt && next.expiresAt <= now) _notify(_queue.shift(), 'expired');
    else if (next.canSpeak && !next.canSpeak()) _notify(_queue.shift(), 'invalidated');
    else break;
  }
  if (!_queue.length) return;

  const item = _queue[0];
  _currentUtterance = item;

  const finish = (reason) => {
    // Ownership first: a late onerror/onend for an already-finished utterance must
    // not touch the timer or the handle that now belong to the current one.
    if (_currentUtterance !== item) return;
    if (_finishCurrent === finish) _finishCurrent = null;
    if (_safetyTimer) {
      clearTimeout(_safetyTimer);
      _safetyTimer = null;
    }
    // Release the slot before touching the native synth: cancel() may invoke
    // onerror re-entrantly, and that callback must find the slot already empty.
    _currentUtterance = null;
    const i = _queue.indexOf(item);
    if (i >= 0) _queue.splice(i, 1);
    if (reason === 'timeout') {
      try {
        synth.cancel();
      } catch {
        /* ignore */
      }
    }
    _notify(item, reason);
    _pump();
  };

  if (item && typeof item === 'object') {
    item.onend = () => finish('end');
    item.onerror = () => finish('error');
  }

  _finishCurrent = finish;
  const textLen = (item && item.text) ? item.text.length : 0;
  const timeoutMs = Math.max(6000, Math.min(30000, textLen * 350 + 4000));
  _safetyTimer = setTimeout(() => finish('timeout'), timeoutMs);

  try {
    synth.speak(item);
  } catch {
    finish('error');
  }
}

export function speak(text, userOpts = {}) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  if (!trimmed) return;
  const synth = _synth();
  if (!synth) return;

  const opts = { ...getDefaultVoiceOpts(), ...userOpts };
  const utterance = _createUtterance(trimmed, opts);
  if (userOpts.code) utterance.code = userOpts.code;
  if (userOpts.priority) utterance.priority = userOpts.priority;
  if (userOpts.expiresAt) utterance.expiresAt = userOpts.expiresAt;
  else if (userOpts.ttlMs) utterance.expiresAt = Date.now() + userOpts.ttlMs;
  if (typeof userOpts.onSpoken === 'function') utterance.onSpoken = userOpts.onSpoken;
  if (typeof userOpts.canSpeak === 'function') utterance.canSpeak = userOpts.canSpeak;

  const high = utterance.priority === 'high';
  if (userOpts.code) {
    // A threshold alert and a regular quote are different messages, even for one symbol.
    const existingIndex = _queue.findIndex((u, idx) =>
      idx > 0 && u.code === userOpts.code && (u.priority === 'high') === high);
    if (existingIndex > 0) {
      const replaced = _queue[existingIndex];
      _queue[existingIndex] = utterance;
      _notify(replaced, 'replaced');
      return;
    }
  }

  while (_queue.length >= MAX_QUEUE_SIZE) {
    const dropIndex = _queue.findIndex((u, idx) => idx > 0 && u.priority !== 'high');
    if (dropIndex < 0 && !high) {
      // Every waiting slot is an alert; an ordinary arrival cannot evict one.
      _notify(utterance, 'dropped');
      return;
    }
    const index = dropIndex > 0 ? dropIndex : (_queue.length > 1 ? 1 : 0);
    const dropped = _queue[index];
    if (index === 0 && dropped === _currentUtterance) {
      // Never evict what the device is already playing: refuse the incoming item instead.
      _notify(utterance, 'dropped');
      return;
    }
    _queue.splice(index, 1);
    _notify(dropped, 'dropped');
  }

  if (high && _queue.length > 1) {
    _queue.splice(1, 0, utterance);
  } else {
    _queue.push(utterance);
  }

  _pump();
}

export function cancel(scope = 'all', matches = null) {
  // Scheduled broadcasts and threshold alerts have independent controls.
  // Keep the same queue/priority convention used when coalescing them.
  const cancelAll = scope === 'all' && !matches;
  const dropped = cancelAll ? _queue.splice(0, _queue.length)
    : _queue.filter(item => (scope === 'all' || (item.priority === 'high') === (scope === 'high'))
      && (!matches || matches(item)));
  if (!cancelAll) {
    for (const item of dropped) _queue.splice(_queue.indexOf(item), 1);
  }

  // The device can only cancel globally. Do not call it if the active
  // utterance belongs to the other control; only remove matching waiters.
  if (cancelAll || dropped.includes(_currentUtterance)) {
    if (_safetyTimer) {
      clearTimeout(_safetyTimer);
      _safetyTimer = null;
    }
    _finishCurrent = null;
    _currentUtterance = null;
    const synth = _synth();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        /* ignore */
      }
    }
  }

  // Notify after the state is clean so a listener can re-enter speak()/cancel() safely.
  for (const item of dropped) _notify(item, 'canceled');
  _pump();
}

const DEFAULT_FIELD_ORDER = Object.freeze(['name', 'price', 'percent']);

function _normalizeFields(fields) {
  const f = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : null;
  if (!f) return { name: true, price: true, percent: true };
  return {
    name: f.name === undefined ? true : !!f.name,
    price: f.price === undefined ? true : !!f.price,
    percent: f.percent === undefined ? true : !!f.percent
  };
}

function _normalizeFieldOrder(order) {
  if (!Array.isArray(order) || !order.length) return [...DEFAULT_FIELD_ORDER];
  const known = ['name', 'price', 'percent'];
  const seen = new Set();
  const out = [];
  for (const k of order) {
    if (known.includes(k) && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  // Fill in any missing known keys at the end.
  for (const k of known) {
    if (!seen.has(k)) {
      out.push(k);
      seen.add(k);
    }
  }
  return out;
}

function _buildSegments(quote) {
  // Returns the formatted { name, price, percent } strings, or null when the
  // quote lacks a usable price/name (keeps formatQuoteSpeech semantics).
  const price = Number(quote.price);
  if (!Number.isFinite(price)) return null;
  const baseName = quote.name || quote.code;
  if (!baseName) return null;

  // No 「现价」 prefix and no 「%」 suffix: TTS reads % as 「百分之」.
  const isFuture = quote.type === 'future' || quote.type === 'futures_global';
  let unit = ' 元';
  if (isFuture) {
    unit = '';
  } else if (quote.type === 'stock_hk' || quote.currency === 'HKD') {
    unit = ' 港币';
  } else if (quote.type === 'stock_us' || quote.currency === 'USD') {
    unit = ' 美元';
  }
  const decimals = Number.isInteger(quote.priceDecimals) && quote.priceDecimals >= 0
    ? quote.priceDecimals
    : (isFuture && quote.priceTick && quote.priceTick < 0.01 ? 3 : 2);
  const priceSeg = `${price.toFixed(decimals)}${unit}`;

  const pct = knownQuotePercent(quote.changePercent);
  const percentSeg = pct === undefined ? undefined : pct === 0
    ? '持平'
    : pct > 0 ? `涨 ${pct.toFixed(2)}` : `跌 ${Math.abs(pct).toFixed(2)}`;

  return { name: baseName, price: priceSeg, percent: percentSeg };
}

export function formatQuoteSpeech(quote, fields, fieldsOrder) {
  if (!quote || typeof quote !== 'object') return '';
  const enabled = _normalizeFields(fields);
  const order = _normalizeFieldOrder(fieldsOrder);
  const segs = _buildSegments(quote);
  if (!segs) return '';

  const parts = [];
  for (const k of order) {
    if (!enabled[k] || segs[k] === undefined) continue;
    parts.push(segs[k]);
  }

  if (!parts.length) return '';
  return parts.join('，');
}

// Dedup-aware variant used by the periodic broadcast: only the fields whose
// formatted value changed since the last spoken broadcast are included (the
// name is always kept so listeners can tell which code is being announced).
// `lastSpoken` is the previous { price, percent } map for this code, or null.
// Returns { text, spoken } — text is '' when nothing changed (skip entirely);
// spoken holds only the values actually included in this broadcast.
export function formatQuoteSpeechDelta(quote, lastSpoken, fields, fieldsOrder) {
  if (!quote || typeof quote !== 'object') return { text: '', spoken: null };
  const enabled = _normalizeFields(fields);
  const order = _normalizeFieldOrder(fieldsOrder);
  const segs = _buildSegments(quote);
  if (!segs) return { text: '', spoken: null };

  const changedPrice = enabled.price && (!lastSpoken || lastSpoken.price !== segs.price);
  const changedPercent = enabled.percent && segs.percent !== undefined &&
    (!lastSpoken || lastSpoken.percent !== segs.percent);
  if (!changedPrice && !changedPercent) return { text: '', spoken: null };

  const include = { name: enabled.name, price: changedPrice, percent: changedPercent };
  const parts = [];
  for (const k of order) {
    if (!include[k]) continue;
    parts.push(segs[k]);
  }
  if (!parts.length) return { text: '', spoken: null };

  const spoken = {};
  if (changedPrice) spoken.price = segs.price;
  if (changedPercent) spoken.percent = segs.percent;
  return { text: parts.join('，'), spoken };
}

// Exposes the raw formatted segments so callers (e.g. the manual test
// broadcast) can seed the dedup memory with what was just spoken.
export function buildQuoteSpeechSegments(quote) {
  if (!quote || typeof quote !== 'object') return null;
  return _buildSegments(quote);
}

export function _internal() {
  return {
    queue: _queue,
    adapter: _adapter,
    getCurrentUtterance: () => _currentUtterance,
    hasSafetyTimer: () => _safetyTimer !== null,
    triggerTimeout: () => {
      if (typeof _finishCurrent === 'function') _finishCurrent('timeout');
    }
  };
}
