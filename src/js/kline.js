import { normalizeCode, toEastmoneySecId, inferAssetType, ASSET_TYPES } from './parser.js';
import { isFutureCode } from './futures/instrument.js';
import { isFuturesMarketOpen, isUsDaylightSavingTime, resolveSessionStrategy } from './marketSession.js';
import {
  parseBeijingDateTimeToChartSeconds,
  parseTencentMinuteToChartSeconds,
  chartTimeToDate,
  chartSecondsToTime,
  getBeijingClockParts,
  getBeijingDate,
  getBeijingMinuteChartSeconds
} from './time.js';

export const PERIODS = Object.freeze({
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '60m': 60,
  '1d': 101,
  '1w': 102,
  '1M': 103
});

export const PERIOD_LABELS = Object.freeze({
  '1m': '1分',
  '5m': '5分',
  '15m': '15分',
  '30m': '30分',
  '60m': '60分',
  '1d': '日K',
  '1w': '周K',
  '1M': '月K'
});

export const DEFAULT_PERIOD = '1d';

export function isValidPeriod(p) {
  return typeof p === 'string' && Object.prototype.hasOwnProperty.call(PERIODS, p);
}

const MINUTE_PERIODS = new Set(['1m', '5m', '15m', '30m', '60m']);
export function isMinutePeriod(p) {
  return typeof p === 'string' && MINUTE_PERIODS.has(p);
}

export function periodToKlt(p) {
  if (!isValidPeriod(p)) return null;
  return PERIODS[p];
}

const KLINE_FIELDS1 = 'f1,f2,f3,f4,f5,f6';
const KLINE_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';

export function buildKlineUrl(code, opts = {}) {
  const secid = toEastmoneySecId(code);
  if (!secid) return null;
  const period = opts.period === undefined ? DEFAULT_PERIOD : opts.period;
  const klt = periodToKlt(period);
  if (klt === null) return null;
  const fqt = opts.fqt === undefined ? 1 : Number(opts.fqt);
  const lmt = opts.lmt === undefined ? 1000 : Number(opts.lmt);
  const beg = opts.beg === undefined ? 0 : Number(opts.beg);
  const end = opts.end === undefined ? 20500000 : Number(opts.end);
  const params = [
    `secid=${secid}`,
    `klt=${klt}`,
    `fqt=${fqt}`,
    `lmt=${lmt}`,
    `beg=${beg}`,
    `end=${end}`,
    `fields1=${KLINE_FIELDS1}`,
    `fields2=${KLINE_FIELDS2}`
  ];
  return `/api/eastmoney-kline/qt/stock/kline/get?${params.join('&')}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}$/;

function _parseKlineTime(str) {
  if (typeof str !== 'string') return null;
  if (DATE_RE.test(str)) return str;
  if (DATETIME_RE.test(str)) {
    return parseBeijingDateTimeToChartSeconds(str);
  }
  return null;
}

function _parseKlineRow(row) {
  if (typeof row !== 'string') return null;
  const parts = row.split(',');
  if (parts.length < 6) return null;
  const time = _parseKlineTime(parts[0]);
  if (time === null) return null;
  const open = parseFloat(parts[1]);
  const close = parseFloat(parts[2]);
  const high = parseFloat(parts[3]);
  const low = parseFloat(parts[4]);
  if (![open, close, high, low].every(Number.isFinite)) return null;
  const volume = parseInt(parts[5], 10);
  const amount = parseFloat(parts[6]) || 0;
  const changePercent = parseFloat(parts[8]) || 0;
  return {
    time,
    open,
    close,
    high,
    low,
    volume: Number.isFinite(volume) ? volume : 0,
    amount,
    changePercent
  };
}

function _resolveCode(data) {
  if (!data || !data.code) return '';
  const numeric = String(data.code);
  if (data.market === 1) return 'sh' + numeric;
  if (data.market === 0) return normalizeCode(numeric) || numeric;
  return normalizeCode(numeric) || numeric;
}

export function parseEastmoneyKline(json) {
  if (!json || typeof json !== 'object') return null;
  const d = json.data;
  if (!d || typeof d !== 'object') return null;
  const code = _resolveCode(d);
  const name = d.name || code;
  const klines = Array.isArray(d.klines) ? d.klines : [];
  const items = [];
  for (const row of klines) {
    const it = _parseKlineRow(row);
    if (it) items.push(it);
  }
  return { code, name, items };
}

function _round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function calcMA(items, n) {
  if (!Array.isArray(items)) return [];
  if (!Number.isInteger(n) || n <= 0 || n > items.length) return [];
  const out = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const c = Number(items[i] && items[i].close);
    if (!Number.isFinite(c)) return [];
    sum += c;
  }
  out.push({ time: items[n - 1].time, value: _round4(sum / n) });
  for (let i = n; i < items.length; i++) {
    const cIn = Number(items[i] && items[i].close);
    const cOut = Number(items[i - n] && items[i - n].close);
    if (!Number.isFinite(cIn) || !Number.isFinite(cOut)) return [];
    sum += cIn - cOut;
    out.push({ time: items[i].time, value: _round4(sum / n) });
  }
  return out;
}

const DEFAULT_UP_COLOR = '#E74C3C';
const DEFAULT_DOWN_COLOR = '#27AE60';

export function isVolumeBarUp(it, prevClose) {
  if (!it) return false;
  const close = Number(it.close);
  const open = Number(it.open);
  const pc = Number(prevClose);
  if (!Number.isFinite(close)) return false;

  // 1. 收盘高于开盘（阳线）-> 红色
  if (Number.isFinite(open) && close > open) return true;

  // 2. 收盘高于昨收（包含高开低走假阴线收涨、一字涨停）-> 红色（如 9.11 新农开发）
  // 必须守卫 pc > 0，防止 prevClose 为 null/0 时退化为 close > 0 导致首根阴线误判为红
  if (Number.isFinite(pc) && pc > 0 && close > pc) return true;

  // 其余情况（收跌、平盘、常规收阴等）-> 绿色
  return false;
}

export function formatVolumeBars(items, opts = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const up = opts.up || DEFAULT_UP_COLOR;
  const down = opts.down || DEFAULT_DOWN_COLOR;
  return items.map((it, i) => {
    const prevClose = i > 0
      ? items[i - 1].close
      : (opts.prevClose !== undefined ? opts.prevClose : (it.prevClose !== undefined ? it.prevClose : null));
    return {
      time: it.time,
      value: Number(it.volume) || 0,
      color: isVolumeBarUp(it, prevClose) ? up : down
    };
  });
}

const TENCENT_PERIOD_TYPE = Object.freeze({
  '1m': 'm1',
  '5m': 'm5',
  '15m': 'm15',
  '30m': 'm30',
  '60m': 'm60',
  '1d': 'day',
  '1w': 'week',
  '1M': 'month'
});

const STOCK_CODE_RE = /^(sh|sz|bj)\d{6}$/i;

function _isTencentMinutePeriod(period) {
  const t = TENCENT_PERIOD_TYPE[period];
  return typeof t === 'string' && /^m\d/.test(t);
}

export function buildTencentKlineUrl(code, opts = {}) {
  if (!code || typeof code !== 'string') return null;
  const asset = inferAssetType(code);
  let param;
  if (asset === ASSET_TYPES.STOCK_CN) {
    if (!STOCK_CODE_RE.test(code)) return null;
    param = code.toLowerCase();
  } else if (asset === ASSET_TYPES.STOCK_HK) {
    const m = code.match(/^(?:hk|r_hk)?(\d{5})$/i);
    if (!m) return null;
    param = `r_hk${m[1]}`;
  } else if (asset === ASSET_TYPES.STOCK_US) {
    if (!/^us[a-z0-9._-]+$/i.test(code)) return null;
    param = code;
  } else {
    return null;
  }
  const period = opts.period === undefined ? DEFAULT_PERIOD : opts.period;
  const type = TENCENT_PERIOD_TYPE[period];
  if (!type) return null;
  const lmtRaw = opts.lmt === undefined ? 320 : Number(opts.lmt);
  const lmt = Number.isFinite(lmtRaw) && lmtRaw > 0 ? Math.floor(lmtRaw) : 320;
  if (_isTencentMinutePeriod(period)) {
    return `/api/qq-kline-min/appstock/app/kline/mkline?param=${param},${type},,${lmt}`;
  }
  return `/api/qq-kline/appstock/app/fqkline/get?param=${param},${type},,,${lmt},qfq`;
}

export function buildTencentYearKlineUrl(code, year = new Date().getFullYear()) {
  if (!code || typeof code !== 'string') return null;
  const asset = inferAssetType(code);
  let param;
  if (asset === ASSET_TYPES.STOCK_CN) {
    if (!STOCK_CODE_RE.test(code)) return null;
    param = code.toLowerCase();
  } else if (asset === ASSET_TYPES.STOCK_HK) {
    const m = code.match(/^(?:hk|r_hk)?(\d{5})$/i);
    if (!m) return null;
    param = `r_hk${m[1]}`;
  } else if (asset === ASSET_TYPES.STOCK_US) {
    if (!/^us[a-z0-9._-]+$/i.test(code)) return null;
    param = code;
  } else {
    return null;
  }
  const safeYear = Number(year);
  if (!Number.isInteger(safeYear) || safeYear < 1990 || safeYear > 2100) return null;
  const variable = `kline_dayqfq${safeYear}`;
  const url = new URL('https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get');
  url.searchParams.set('_var', variable);
  url.searchParams.set('param', `${param},day,${safeYear - 1}-01-01,${safeYear}-12-31,640,qfq`);
  return url.toString();
}

export function parseTencentKlineAssignment(text, period = '1d') {
  if (typeof text !== 'string') return null;
  const equalsAt = text.indexOf('=');
  if (equalsAt < 0) return null;
  try {
    const payload = text.slice(equalsAt + 1).trim().replace(/;$/, '');
    return parseTencentKline(JSON.parse(payload), period);
  } catch {
    return null;
  }
}

const TENCENT_MINUTE_TIME_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;

function _parseTencentMinuteTime(raw) {
  if (!TENCENT_MINUTE_TIME_RE.test(String(raw))) return null;
  return parseTencentMinuteToChartSeconds(raw);
}

function _parseTencentRow(row, isMinute) {
  if (!Array.isArray(row) || row.length < 6) return null;
  const time = isMinute ? _parseTencentMinuteTime(row[0]) : (DATE_RE.test(String(row[0])) ? String(row[0]) : null);
  if (time === null) return null;
  const open = parseFloat(row[1]);
  const close = parseFloat(row[2]);
  const high = parseFloat(row[3]);
  const low = parseFloat(row[4]);
  if (![open, close, high, low].every(Number.isFinite)) return null;
  const volume = parseFloat(row[5]);
  return {
    time,
    open,
    close,
    high,
    low,
    volume: Number.isFinite(volume) ? volume : 0,
    amount: 0,
    changePercent: 0
  };
}

export function parseTencentKline(json, period) {
  if (!json || typeof json !== 'object') return null;
  const data = json.data;
  if (!data || typeof data !== 'object') return null;
  const codes = Object.keys(data);
  if (!codes.length) return null;
  const code = codes[0].toLowerCase();
  const obj = data[codes[0]];
  if (!obj || typeof obj !== 'object') return { code, name: code, items: [] };

  const type = TENCENT_PERIOD_TYPE[period] || 'day';
  const isMinute = /^m\d/.test(type);

  let rows;
  if (isMinute) {
    rows = obj[type];
  } else {
    rows = obj['qfq' + type] || obj[type];
  }
  if (!Array.isArray(rows)) rows = [];

  let name = code;
  if (obj.qt && typeof obj.qt === 'object') {
    const qtRow = obj.qt[codes[0]];
    if (Array.isArray(qtRow) && qtRow.length > 1 && qtRow[1]) {
      name = String(qtRow[1]);
    }
  }

  const items = [];
  for (const row of rows) {
    const it = _parseTencentRow(row, isMinute);
    if (it) items.push(it);
  }
  return { code, name, items };
}

export const LIMIT_UP_COLOR = '#FFD700';
export const LIMIT_BROKEN_COLOR = '#E040FB';

const ST_RE = /^\s*\*?st\b/i;

export function getPriceLimit(code, name) {
  if (typeof code !== 'string' || code.length === 0) return 10;
  if (inferAssetType(code) !== ASSET_TYPES.STOCK_CN) return null;
  // 北交所涨跌停 30%（北交所不适用 5% ST 规则）
  if (/^bj/i.test(code)) return 30;
  // 去掉 sh/sz/bj 前缀后看前缀号
  const numeric = code.replace(/^(sh|sz|bj)/i, '');
  // 创业板 300xxx / 301xxx 涨跌停 20%（注册制规则：ST 股票亦为 20%）
  if (numeric.startsWith('30')) return 20;
  // 科创板 688xxx / 689xxx (CDR) 涨跌停 20%（注册制规则：ST 股票亦为 20%）
  if (numeric.startsWith('688') || numeric.startsWith('689')) return 20;
  // 北交所股票代码以 8/43/92 开头（即便无 bj 前缀亦为 30%）
  if (numeric.startsWith('8') || numeric.startsWith('43') || numeric.startsWith('92')) return 30;
  // 仅沪深主板 ST / *ST 股票涨跌停为 5%
  if (typeof name === 'string' && ST_RE.test(name)) return 5;
  return 10;
}

export function classifyKlineBar(item, prevClose, limit) {
  if (!item || limit === null) return 'normal';
  const pc = Number(prevClose);
  if (!Number.isFinite(pc) || pc <= 0) return 'normal';
  const lim = Number(limit) || 10;
  // 与同花顺指标一致：close 阈值 (limit - 0.2)，high 阈值 (limit - 0.9)
  const closeThreshold = lim - 0.2;
  const highThreshold = lim - 0.9;
  const closePct = (item.close / pc - 1) * 100;
  const highPct = (item.high / pc - 1) * 100;
  // 涨停：收盘 == 最高 且 close 涨幅达标
  if (closePct >= closeThreshold && item.close >= item.high - 1e-6) return 'limit-up';
  // 炸板：最高触及涨停区 但 收盘 < 最高
  if (highPct >= highThreshold && item.close < item.high) return 'limit-up-failed';
  return 'normal';
}

export function formatCandleColors(items, code, name) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = getPriceLimit(code, name);
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const prevClose = i > 0 ? items[i - 1].close : null;
    const cls = classifyKlineBar(it, prevClose, limit);
    let color = null;
    if (cls === 'limit-up') color = LIMIT_UP_COLOR;
    else if (cls === 'limit-up-failed') color = LIMIT_BROKEN_COLOR;
    if (color) {
      out[i] = {
        time: it.time,
        open: it.open,
        high: it.high,
        low: it.low,
        close: it.close,
        color,
        borderColor: color,
        wickColor: color
      };
    } else {
      out[i] = {
        time: it.time,
        open: it.open,
        high: it.high,
        low: it.low,
        close: it.close
      };
    }
  }
  return out;
}

// Apply a live tick (current price) to a K-line array's last bar.
// - Day / week / month: only `close` is updated; high/low/open untouched.
// - Minute (m1/m5/m15/m30/m60): `close` updated and `high`/`low` are expanded
//   to encompass the new price so the in-progress bar reflects the current
//   price's wick extremes.
// Returns a new array; input is not mutated. Returns the input unchanged
// when invalid (empty / non-finite price / non-positive price).
export function applyLiveTickToKline(items, livePrice, period) {
  if (!Array.isArray(items) || !items.length) return items;
  const price = Number(livePrice);
  if (!Number.isFinite(price) || price <= 0) return items;

  const last = items[items.length - 1];
  const updated = { ...last, close: price };

  if (isMinutePeriod(period)) {
    const prevHigh = Number(last.high);
    const prevLow = Number(last.low);
    updated.high = Number.isFinite(prevHigh) ? Math.max(prevHigh, price) : price;
    updated.low = Number.isFinite(prevLow) ? Math.min(prevLow, price) : price;
  }

  return [...items.slice(0, -1), updated];
}

function _positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function getQuoteBeijingTimeMinutes(quote, targetDate = null) {
  if (!quote || typeof quote !== 'object') return null;
  if (typeof quote.updateTime === 'string') {
    const digits = quote.updateTime.replace(/\D/g, '');
    let tStr = '';
    if (digits.length >= 14) {
      if (targetDate) {
        const targetDateDigits = String(targetDate).replace(/\D/g, '').slice(0, 8);
        if (targetDateDigits.length === 8 && digits.slice(0, 8) !== targetDateDigits) {
          return null;
        }
      }
      tStr = digits.slice(8, 14);
    } else if (digits.length === 6) {
      tStr = digits;
    }
    if (tStr.length === 6) {
      const h = Number(tStr.slice(0, 2));
      const m = Number(tStr.slice(2, 4));
      const s = Number(tStr.slice(4, 6));
      if (Number.isFinite(h) && Number.isFinite(m)) {
        return h * 60 + m + (Number.isFinite(s) ? s / 60 : 0);
      }
    }
  }
  if (typeof quote.time === 'string') {
    const parts = quote.time.split(':').map(Number);
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      return parts[0] * 60 + parts[1] + (Number.isFinite(parts[2]) ? parts[2] / 60 : 0);
    }
  }
  return null;
}

export function applyLiveQuoteToKline(items, quote, period, code, now = new Date()) {
  if (!Array.isArray(items) || !items.length || !quote || typeof quote !== 'object') return items;
  // OHLCV quotes describe a whole trading day, not an individual minute bar.
  // Across sources and sessions the bar timestamp may label its start or end;
  // keep the authoritative period data instead of assigning a snapshot to it.
  if (isMinutePeriod(period) || quote.stale === true) return items;
  const price = _positiveNumber(quote.price);
  if (!price) return items;

  const last = items[items.length - 1];
  const lastDate = chartTimeToDate(last && last.time);
  const rawTargetDate = quote.tradingDay || quote.date || (quote.quoteDate && typeof quote.quoteDate === 'string' && quote.quoteDate.length === 8
    ? `${quote.quoteDate.slice(0, 4)}-${quote.quoteDate.slice(4, 6)}-${quote.quoteDate.slice(6, 8)}`
    : null);
  const targetDate = rawTargetDate ? (chartTimeToDate(rawTargetDate) || rawTargetDate) : null;
  // An older trading day's OHLCV cannot update a newer daily candle.
  // Weekly/monthly bars have different date-label semantics.
  if (period === '1d' && lastDate && targetDate && targetDate < lastDate) return items;

  const quoteHigh = _positiveNumber(quote.high);
  const quoteLow = _positiveNumber(quote.low);
  const quoteOpen = _positiveNumber(quote.open);
  const quoteVolume = _positiveNumber(quote.volume);
  const quoteAmount = _positiveNumber(quote.amount);

  const effectiveCode = code || (quote && quote.code);
  const isAStock = Boolean(effectiveCode && inferAssetType(effectiveCode) === ASSET_TYPES.STOCK_CN);

  if (isAStock) {
    const clockDate = typeof now === 'string' ? new Date(now) : (now instanceof Date ? now : new Date());
    const parts = getBeijingClockParts(clockDate);
    const min = parts.hour * 60 + parts.minute;
    if (min < 9 * 60 + 25) {
      if (period === '1d') {
        const todayBeijing = getBeijingDate(clockDate);
        if (lastDate && targetDate && lastDate < targetDate) {
          if (targetDate === todayBeijing) {
            const newTime = typeof last.time === 'number' ? parseBeijingDateTimeToChartSeconds(targetDate) : targetDate;
            const newBar = {
              time: newTime,
              open: price,
              high: price,
              low: price,
              close: price,
              volume: 0,
              amount: 0,
              preview: true,
              previewDate: targetDate,
              changePercent: Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : 0
            };
            return [...items, newBar];
          }
          return items;
        }
        if (lastDate && targetDate && lastDate === targetDate) {
          if (targetDate === todayBeijing) {
            const updated = {
              ...last,
              open: price,
              high: price,
              low: price,
              close: price,
              preview: true,
              previewDate: targetDate
            };
            if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
            return [...items.slice(0, -1), updated];
          }
          // Already-closed trading day: only update close, preserve official open/high/low without preview flag
          const updated = {
            ...last,
            close: price
          };
          if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
          return [...items.slice(0, -1), updated];
        }
        return items;
      }
      if (period === '1w' || period === '1M') {
        // Aggregated periods (1w, 1M) of A-shares during pre-open 09:15-09:25:
        // Freeze high/low (do not consume external quote.high/low, do not min/max)
        const updated = {
          ...last,
          close: price
        };
        if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
        return [...items.slice(0, -1), updated];
      }
    }
  }

  if (period === '1d' && lastDate && targetDate && lastDate < targetDate) {
    const newTime = typeof last.time === 'number' ? parseBeijingDateTimeToChartSeconds(targetDate) : targetDate;
    if (isAStock) {
      const quoteTimeMinutes = getQuoteBeijingTimeMinutes(quote, targetDate);
      const isPostOpenTime = quoteTimeMinutes !== null && quoteTimeMinutes >= 9 * 60 + 25;
      const hasValidOpen = Boolean(quoteOpen && quoteOpen > 0);

      // Residual Risk Note on Eastmoney / Unknown-Time Fallback Channel:
      // When exchange timestamp is unknown (quoteTimeMinutes === null), the append branch strictly
      // refuses to create an official non-preview bar to prevent pre-open call auction virtual prices
      // from permanently locking the daily open and low. Quotes with unknown timestamp will only
      // append a preview: true bar. Upgrading to an official bar requires an explicit post-open
      // timestamp (>= 09:25) or subsequent in-place price discovery.
      const hasOfficialTrade = isPostOpenTime && hasValidOpen;

      if (!hasOfficialTrade) {
        const newBar = {
          time: newTime,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 0,
          amount: 0,
          preview: true,
          previewDate: targetDate,
          changePercent: Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : 0
        };
        return [...items, newBar];
      }

      const clockDate = typeof now === 'string' ? new Date(now) : (now instanceof Date ? now : new Date());
      const clockParts = getBeijingClockParts(clockDate);
      const clockMinutes = clockParts.hour * 60 + clockParts.minute;
      const isContinuousTrading = clockMinutes >= 9 * 60 + 30;

      const open = quoteOpen || price;
      const high = isContinuousTrading
        ? Math.max(open, price, quoteHigh || 0)
        : Math.max(open, price);
      const lowCandidates = (isContinuousTrading
        ? [open, price, quoteLow]
        : [open, price]
      ).filter((v) => v > 0);
      const low = lowCandidates.length ? Math.min(...lowCandidates) : price;
      const newBar = {
        time: newTime,
        open,
        high,
        low,
        close: price,
        volume: quoteVolume || 0,
        amount: quoteAmount || 0,
        changePercent: Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : 0
      };
      return [...items, newBar];
    }
    const open = quoteOpen || price;
    const high = Math.max(price, quoteHigh || 0, open);
    const lowCandidates = [quoteLow, price, open].filter((v) => v > 0);
    const low = lowCandidates.length ? Math.min(...lowCandidates) : price;
    const newBar = {
      time: newTime,
      open,
      high,
      low,
      close: price,
      volume: quoteVolume || 0,
      amount: quoteAmount || 0,
      changePercent: Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : 0
    };
    return [...items, newBar];
  }

  const updated = { ...last, close: price };
  if (period === '1d' && isAStock) {
    const clockDate = typeof now === 'string' ? new Date(now) : (now instanceof Date ? now : new Date());
    const clockParts = getBeijingClockParts(clockDate);
    const clockMinutes = clockParts.hour * 60 + clockParts.minute;
    const isContinuousTrading = clockMinutes >= 9 * 60 + 30;

    // 收盘重验取得了成交量更完整的同日日柱，不能再被盘中快照倒写。
    if (!last.preview && lastDate === targetDate && clockMinutes >= 15 * 60 &&
        Number(last.volume) > (quoteVolume || 0)) {
      const minutes = getQuoteBeijingTimeMinutes(quote, targetDate);
      if (minutes !== null && minutes < 15 * 60) return items;
    }

    if (last.preview) {
      const quoteTimeMinutes = getQuoteBeijingTimeMinutes(quote, targetDate);
      const isPostOpenTime = quoteTimeMinutes !== null && quoteTimeMinutes >= 9 * 60 + 25;
      const hasValidOpen = Boolean(quoteOpen && quoteOpen > 0);

      // Residual Risk Note on In-Place Preview Upgrade:
      // Upgrading from preview to official bar strictly requires explicit post-open exchange timestamp
      // (>= 09:25) and valid open (isPostOpenTime && hasValidOpen). Quotes with unknown exchange timestamp
      // (e.g. Eastmoney fallback) conservatively remain in preview mode (real-time price updates with volume: 0)
      // until official post-open timestamp arrives, preventing call auction virtual price drifts from locking low.
      const hasOfficialTradeEvidence = isPostOpenTime && hasValidOpen;

      if (hasOfficialTradeEvidence) {
        const open = quoteOpen || price;
        updated.open = open;
        updated.high = isContinuousTrading
          ? Math.max(open, price, quoteHigh || 0)
          : Math.max(open, price);
        const lowCandidates = (isContinuousTrading
          ? [open, price, quoteLow]
          : [open, price]
        ).filter((v) => v > 0);
        updated.low = lowCandidates.length ? Math.min(...lowCandidates) : price;
        delete updated.preview;
        updated.previewDate = last.previewDate || targetDate;
      } else {
        // Still in pre-open preview mode (or stale snapshot without confirmed trade):
        // Collapse prices to current preview price and keep volume/amount strictly at 0.
        updated.open = price;
        updated.high = price;
        updated.low = price;
        updated.close = price;
        updated.volume = 0;
        updated.amount = 0;
        updated.preview = true;
        updated.previewDate = last.previewDate || targetDate;
        if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
        return [...items.slice(0, -1), updated];
      }
    } else {
      const lastHigh = _positiveNumber(last.high) || price;
      const lastLow = _positiveNumber(last.low) || price;
      if (isContinuousTrading) {
        updated.high = Math.max(lastHigh, quoteHigh || 0, price);
        const lowCandidates = [lastLow, quoteLow, price].filter((v) => v > 0);
        updated.low = lowCandidates.length ? Math.min(...lowCandidates) : price;
        if (quoteOpen) updated.open = quoteOpen;
      } else {
        const quoteTimeMinutes = getQuoteBeijingTimeMinutes(quote, targetDate);
        const isPostOpenTime = quoteTimeMinutes !== null && quoteTimeMinutes >= 9 * 60 + 25;
        if (!isPostOpenTime) {
          // Handover window 09:25-09:30 for official bar (Fail-Closed Guard):
          // Incoming quote either has a confirmed pre-open timestamp (< 09:25) or lacks an exchange timestamp
          // (quoteTimeMinutes === null, e.g. Eastmoney fallback or cross-date timestamp downgrade).
          // Strictly reject writing to official bar (open/high/low/close/volume/amount) to prevent
          // un-matched call auction virtual prices from polluting official trade data and locking daily low.
          return items;
        }

        // Verified post-open exchange timestamp (quoteTimeMinutes >= 09:25):
        updated.high = Math.max(lastHigh, price);
        updated.low = Math.min(lastLow, price);
        if (quoteOpen) updated.open = quoteOpen;
      }
    }
    if (quoteVolume) updated.volume = quoteVolume;
    if (quoteAmount) updated.amount = quoteAmount;
    if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
    return [...items.slice(0, -1), updated];
  }

  const lastHigh = _positiveNumber(last.high);
  const lastLow = _positiveNumber(last.low);
  updated.high = Math.max(lastHigh, quoteHigh, price);
  const lowCandidates = [lastLow, quoteLow, price].filter((value) => value > 0);
  updated.low = lowCandidates.length ? Math.min(...lowCandidates) : price;

  if (period === '1d') {
    if (quoteOpen) updated.open = quoteOpen;
    if (quoteVolume) updated.volume = quoteVolume;
    if (quoteAmount) updated.amount = quoteAmount;
    if (Number.isFinite(Number(quote.changePercent))) updated.changePercent = Number(quote.changePercent);
  }

  return [...items.slice(0, -1), updated];
}

function _isTradingMinute(parts, isAStock = true) {
  const minutes = parts.hour * 60 + parts.minute;
  if (!isAStock) {
    return (
      (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) ||
      (minutes >= 13 * 60 && minutes < 15 * 60)
    );
  }
  return (
    (minutes >= 9 * 60 + 15 && minutes <= 9 * 60 + 25) ||
    (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) ||
    (minutes >= 13 * 60 && minutes < 15 * 60)
  );
}

// Frozen market (lunch break, pre-open, after close, overnight): the live
// quote IS the day's authoritative last-traded price, but the intraday series
// may come from a cached/truncated source whose final point disagrees with it.
// Correct the last point's close in place instead of appending a new minute —
// there is no new minute to append while trading is halted. The last point's
// high/low/volume belong to its own minute's real trades and stay untouched;
// avgPrice can be recomputed because quote volume/amount are day-cumulative.
function _correctLastIntradayPoint(items, quote, nowMinute, now = new Date()) {
  const last = items[items.length - 1];
  const lastTime = Number(last && last.time);
  if (!Number.isFinite(nowMinute) || !Number.isFinite(lastTime) || nowMinute < lastTime) return items;
  const timeStr = typeof last.time === 'number' ? chartSecondsToTime(last.time) : String(last.time).slice(-5);
  if (timeStr === '09:25') {
    const dateObj = typeof now === 'string' ? new Date(now) : (now instanceof Date ? now : new Date());
    const parts = getBeijingClockParts(dateObj);
    const min = parts.hour * 60 + parts.minute;
    if (min >= 9 * 60 + 26 && min < 9 * 60 + 30) {
      return items;
    }
  }
  const price = _positiveNumber(quote.price);
  if (!price || Number(last.close) === price) return items;
  const prevClose = _positiveNumber(quote.prevClose) || _positiveNumber(last && (last.preClose || last.prevClose));
  const corrected = {
    ...last,
    close: price,
    price,
    percent: prevClose > 0
      ? (price / prevClose - 1) * 100
      : (Number.isFinite(Number(last && last.percent)) ? Number(last.percent) : 0)
  };
  const cumulativeVolume = _positiveNumber(quote.volume);
  const cumulativeAmount = _positiveNumber(quote.amount);
  const avgPrice = cumulativeAmount > 0 && cumulativeVolume > 0
    ? cumulativeAmount / (cumulativeVolume * 100)
    : 0;
  if (avgPrice > 0) corrected.avgPrice = avgPrice;
  return [...items.slice(0, -1), corrected];
}

function _quoteMatchesMinute(quote, wallSeconds) {
  if (typeof quote.updateTime !== 'string' || !/^\d{12}[0-5]\d$/.test(quote.updateTime) || !Number.isFinite(wallSeconds)) return false;
  const wall = new Date(wallSeconds * 1000);
  return Number.isFinite(wall.getTime()) &&
    quote.updateTime.slice(0, 12) === wall.toISOString().slice(0, 16).replace(/\D/g, '');
}

export function applyLiveQuoteToIntraday(items, quote, now = new Date(), isFuture = false, tradingDates = []) {
  if (!Array.isArray(items) || !items.length || !quote || typeof quote !== 'object') return items;
  // A failed quote may be retained for the table, but cannot establish a minute price.
  // Keep both live merges and post-fetch reconciliation from overwriting real data.
  if (quote.stale === true) return items;
  const price = _positiveNumber(quote.price);
  if (!price) return items;
  const isFut = isFuture || quote.type === 'future' || quote.type === 'futures_global' || quote.isFuture || (quote.code && isFutureCode(quote.code));
  const time = getBeijingMinuteChartSeconds(now);
  if (!Number.isFinite(time)) return items;
  const last = items[items.length - 1];
  const lastTime = Number(last && last.time);
  if (isFut) {
    if (!isFuturesMarketOpen(now, tradingDates, quote.code ? [quote.code] : [])) return items;
  } else {
    const strategy = resolveSessionStrategy(quote.code);
    const foreign = strategy.assetType === ASSET_TYPES.STOCK_HK || strategy.assetType === ASSET_TYPES.STOCK_US;
    const stamped = Boolean(quote.updateTime);
    if (foreign) {
      // Tencent reports exchange-local time. Without that source timestamp
      // (e.g. Eastmoney fallback), keep the authoritative minute feed only.
      if (quote.source !== 'tencent' || !Number.isFinite(lastTime) || !strategy.isTradingNow(now) ||
          strategy.getTradingDay(lastTime) !== strategy.getTradingDay(now)) return items;
      const offset = strategy.assetType === ASSET_TYPES.STOCK_US
        ? (isUsDaylightSavingTime(now) ? 12 : 13) * 3600 : 0;
      if (!_quoteMatchesMinute(quote, time - offset)) return items;
    } else {
      const isAStock = quote.code
        ? inferAssetType(String(quote.code)) === ASSET_TYPES.STOCK_CN
        : (!quote.type || quote.type === 'stock');
      const trading = _isTradingMinute(getBeijingClockParts(now), isAStock);
      // A received quote's explicit timestamp cannot be relabelled as a
      // different minute. Preserve the established untimed domestic fallback.
      const tradingDate = quote.tradingDay || quote.date || quote.quoteDate;
      if (tradingDate && String(tradingDate).replace(/-/g, '') !== getBeijingDate(now).replace(/-/g, '')) return items;
      if (stamped && (!_quoteMatchesMinute(quote, trading ? time : lastTime) ||
          quote.updateTime.slice(0, 8) !== getBeijingDate(now).replace(/-/g, ''))) return items;
      if (!trading) {
        return _correctLastIntradayPoint(items, quote, time, now);
      }
    }
  }

  if (Number.isFinite(lastTime) && time < lastTime) return items;
  const sameMinute = lastTime === time;
  const priorItems = sameMinute ? items.slice(0, -1) : items;
  const priorVolume = priorItems.reduce((sum, item) => sum + Math.max(0, Number(item && item.volume) || 0), 0);
  const cumulativeVolume = _positiveNumber(quote.volume);
  const minuteVolume = cumulativeVolume > 0
    ? Math.max(0, cumulativeVolume - priorVolume)
    : Math.max(0, Number(sameMinute && last ? last.volume : 0) || 0);
  const cumulativeAmount = _positiveNumber(quote.amount);
  const avgPrice = cumulativeAmount > 0 && cumulativeVolume > 0
    ? cumulativeAmount / (cumulativeVolume * 100)
    : _positiveNumber(last && last.avgPrice);
  const prevClose = _positiveNumber(quote.prevClose) || _positiveNumber(last && (last.preClose || last.prevClose));
  const base = sameMinute ? last : null;
  const baseOpen = _positiveNumber(base && base.open) || price;
  const baseHigh = _positiveNumber(base && base.high) || price;
  const baseLow = _positiveNumber(base && base.low) || price;
  const point = {
    ...(base || {}),
    time,
    open: baseOpen,
    high: Math.max(baseHigh, price),
    low: Math.min(baseLow, price),
    close: price,
    price,
    volume: minuteVolume,
    amount: Math.max(0, Number(base && base.amount) || 0),
    avgPrice,
    preClose: prevClose,
    percent: prevClose > 0 ? (price / prevClose - 1) * 100 : 0,
    changePercent: prevClose > 0 ? (price / prevClose - 1) * 100 : 0
  };
  return sameMinute ? [...priorItems, point] : [...items, point];
}

export function filterKlineItemsByDate(items, date, code) {
  if (!Array.isArray(items) || !date) return [];
  const strategy = code ? resolveSessionStrategy(code) : null;
  return items.filter((it) => {
    if (!it || !Number.isFinite(Number(it.time))) return false;
    const itemTradingDay = (strategy && strategy.getTradingDay)
      ? strategy.getTradingDay(it.time)
      : chartTimeToDate(it.time);
    return itemTradingDay === date;
  });
}

export function getLastKlineDate(items) {
  if (!Array.isArray(items) || !items.length) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const date = chartTimeToDate(items[i] && items[i].time);
    if (date) return date;
  }
  return '';
}
