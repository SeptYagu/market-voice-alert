import {
  inferAssetType,
  normalizeCode,
  toEastmoneySecId,
  parseEastmoney,
  parseSinaFuture,
  parseSinaGlobalFuture,
  setUsMarketId,
  _resolveRowTradingDay,
  parseEastmoneyTrends
} from '../src/js/parser.js';
import {
  GLOBAL_FUTURES_CATALOG
} from '../src/js/futures/globalCatalog.js';
import {
  resolveSessionStrategy,
  isUsDaylightSavingTime,
  getVoiceEligibleCodes,
  chinaStockStrategy,
  chinaFuturesStrategy,
  hkStockStrategy,
  usStockStrategy,
  globalFuturesStrategy
} from '../src/js/marketSession.js';
import { formatQuoteSpeech } from '../src/js/tts.js';
import { formatAlertMessage } from '../src/js/alert.js';
import {
  createStockSearchIndex,
  searchStocks
} from '../src/js/services/stockSearchService.js';
import { decideVoiceSchedule } from '../src/js/services/voiceSchedule.js';
import { EASTMONEY_FIELDS, _isTradingSessionTime, fetchQuotes } from '../src/js/api.js';
import { filterKlineItemsByDate, applyLiveQuoteToKline } from '../src/js/kline.js';
import { filterIntradaySessions, isHistoricalIntradayDate, isHistoricalSnapshotComplete } from '../server/intradayService.js';
import { filterMinuteBarsForTradingDay } from '../server/futures/futuresKlineService.js';
import { resolveProxyTarget } from '../server/proxyRoutes.js';
import { buildExportCsv } from '../src/js/services/batchExportService.js';
import { parseBeijingDateTimeToChartSeconds, chartTimeToDate, chartSecondsToTime, chartSecondsToDate } from '../src/js/time.js';

QUnit.module('Phase 1: inferAssetType 全值域覆盖与正交路由断言', () => {
  QUnit.test('严格区分国内期货、外盘期货、港股、美股及 A 股', (t) => {
    t.equal(inferAssetType('SI0'), 'futures_cn', '国内工业硅 SI0');
    t.equal(inferAssetType('RB0'), 'futures_cn', '国内螺纹钢 RB0');
    t.equal(inferAssetType('T0'), 'futures_cn', '国内国债期货 T0');
    t.equal(inferAssetType('IF0'), 'futures_cn', '国内股指期货 IF0');

    t.equal(inferAssetType('GL_SI0'), 'futures_global', '外盘白银 GL_SI0');
    t.equal(inferAssetType('GL_CL0'), 'futures_global', '外盘原油 GL_CL0');
    t.equal(inferAssetType('GL_A50'), 'futures_global', '外盘 A50 GL_A50');
    t.equal(inferAssetType('GL_HSI'), 'futures_global', '外盘恒指 GL_HSI');
    t.equal(inferAssetType('hf_SI'), 'futures_global', '新浪外盘备源 hf_SI');
    t.equal(inferAssetType('hf_HSI'), 'futures_global', '新浪外盘备源 hf_HSI');
    t.equal(inferAssetType('hf_CL'), 'futures_global', '新浪外盘备源 hf_CL');
    t.equal(inferAssetType('hf_CHA50CFD'), 'futures_global', '新浪外盘备源 hf_CHA50CFD');

    t.equal(inferAssetType('sh600519'), 'stock_cn', 'A股 sh600519');
    t.equal(inferAssetType('sz000001'), 'stock_cn', 'A股 sz000001');
    t.equal(inferAssetType('bj830799'), 'stock_cn', '北交所 bj830799');
    t.equal(inferAssetType('600519'), 'stock_cn', '6位纯数字 600519');

    t.equal(inferAssetType('hk00700'), 'stock_hk', '港股 hk00700');
    t.equal(inferAssetType('r_hk00700'), 'stock_hk', '腾讯前缀港股 r_hk00700');

    t.equal(inferAssetType('usAAPL'), 'stock_us', '美股 usAAPL');
    t.equal(inferAssetType('usBRK.A'), 'stock_us', '美股带点 usBRK.A');
    t.equal(inferAssetType('usBRK.B'), 'stock_us', '美股带点 usBRK.B');
    t.equal(inferAssetType('usBF.B'), 'stock_us', '美股带点 usBF.B');
    t.equal(inferAssetType('BRK.A'), 'stock_us', '不带 us 前缀的点号美股 BRK.A');
    t.equal(inferAssetType('BRK_B'), 'stock_us', '下划线美股 BRK_B');

    t.equal(inferAssetType('unknown_foo'), 'stock_cn', '未知代码安全兜底 A 股');
  });
});

QUnit.module('Phase 1: normalizeCode 安全准入与 hf_* 拦截', () => {
  QUnit.test('严格拦截 hf_* 内部备源码，规范化 GL_* 及港美 A 股', (t) => {
    t.equal(normalizeCode('hf_CL'), null, '拦截 hf_CL');
    t.equal(normalizeCode('hf_SI'), null, '拦截 hf_SI');
    t.equal(normalizeCode('hf_CHA50CFD'), null, '拦截 hf_CHA50CFD');

    t.equal(normalizeCode('GL_CL0'), 'GL_CL0');
    t.equal(normalizeCode('gl_cl0'), 'GL_CL0');
    t.equal(normalizeCode('gl_a50'), 'GL_A50');
    t.equal(normalizeCode('gl_hsi'), 'GL_HSI');

    t.equal(normalizeCode('hk00700'), 'hk00700');
    t.equal(normalizeCode('r_hk00700'), 'hk00700');
    t.equal(normalizeCode('usaapl'), 'usAAPL');
    t.equal(normalizeCode('usBRK.A'), 'usBRK.A');

    t.equal(normalizeCode('600519'), 'sh600519');
    t.equal(normalizeCode('000001'), 'sz000001');
    t.equal(normalizeCode('830799'), 'bj830799');
  });
});

QUnit.module('Phase 1: toEastmoneySecId 映射与市场注册表', () => {
  QUnit.test('东财市场 secid 规范映射 10 大外盘期货与港美标的', (t) => {
    t.equal(toEastmoneySecId('GL_CL0'), '102.CL00Y', 'NYMEX 原油');
    t.equal(toEastmoneySecId('GL_GC0'), '101.GC00Y', 'COMEX 黄金');
    t.equal(toEastmoneySecId('GL_SI0'), '101.SI00Y', 'COMEX 白银');
    t.equal(toEastmoneySecId('GL_HG0'), '101.HG00Y', 'COMEX 美铜');
    t.equal(toEastmoneySecId('GL_NG0'), '102.NG00Y', 'NYMEX 天然气');
    t.equal(toEastmoneySecId('GL_NQ0'), '103.NQ00Y', 'CME 纳指');
    t.equal(toEastmoneySecId('GL_ES0'), '103.ES00Y', 'CME 标普');
    t.equal(toEastmoneySecId('GL_YM0'), '103.YM00Y', 'CME 道指');
    t.equal(toEastmoneySecId('GL_A50'), '104.CN00Y', 'SGX 富时 A50');
    t.equal(toEastmoneySecId('GL_HSI'), '134.HSI_M', 'HKFE 恒指主力');

    t.equal(toEastmoneySecId('hk00700'), '116.00700', '港股 116 市场');
    t.equal(toEastmoneySecId('usAAPL'), '105.AAPL', '美股 NASDAQ 105');
    t.equal(toEastmoneySecId('usBABA'), '106.BABA', '美股 NYSE 106');
    t.equal(toEastmoneySecId('usSPY'), '107.SPY', '美股 AMEX 107');
    t.equal(toEastmoneySecId('usBRK.A'), '106.BRK_A', '美股带点点号转下划线');
  });
});

QUnit.module('Phase 1: parseEastmoney 缩放系数与多市场行情解析', () => {
  QUnit.test('EASTMONEY_FIELDS 必须包含 f107 市场号字段', (t) => {
    t.true(EASTMONEY_FIELDS.includes('f107'), 'EASTMONEY_FIELDS must include f107');
  });

  QUnit.test('10 大外盘期货 qtDivisor 精确缩放', (t) => {
    const catalog = GLOBAL_FUTURES_CATALOG;

    // GL_CL0 (divisor: 100)
    const clJson = { data: { f107: catalog.GL_CL0.marketId, f57: catalog.GL_CL0.eastmoneySymbol, f43: 10372, f60: 10000, f58: '纽约原油', f170: 372 } };
    const cl = parseEastmoney(clJson);
    t.equal(cl.code, 'GL_CL0');
    t.equal(cl.type, 'futures_global');
    t.equal(cl.price, 103.72);
    t.equal(cl.prevClose, 100);
    t.equal(cl.change, 3.72);
    t.equal(cl.changePercent, 3.72);

    // GL_GC0 (divisor: 10)
    const gcJson = { data: { f107: catalog.GL_GC0.marketId, f57: catalog.GL_GC0.eastmoneySymbol, f43: 27000, f60: 26500, f58: '纽约黄金' } };
    const gc = parseEastmoney(gcJson);
    t.equal(gc.code, 'GL_GC0');
    t.equal(gc.price, 2700.0);
    t.equal(gc.prevClose, 2650.0);

    // GL_SI0 (divisor: 1000)
    const siJson = { data: { f107: catalog.GL_SI0.marketId, f57: catalog.GL_SI0.eastmoneySymbol, f43: 31500, f60: 30000, f58: '纽约白银' } };
    const si = parseEastmoney(siJson);
    t.equal(si.code, 'GL_SI0');
    t.equal(si.price, 31.5);
    t.equal(si.prevClose, 30.0);

    // GL_HG0 (divisor: 10000)
    const hgJson = { data: { f107: catalog.GL_HG0.marketId, f57: catalog.GL_HG0.eastmoneySymbol, f43: 45678, f60: 45000, f58: '纽约美铜' } };
    const hg = parseEastmoney(hgJson);
    t.equal(hg.code, 'GL_HG0');
    t.equal(hg.price, 4.5678);
    t.equal(hg.prevClose, 4.5);

    // GL_NG0 (divisor: 1000)
    const ngJson = { data: { f107: catalog.GL_NG0.marketId, f57: catalog.GL_NG0.eastmoneySymbol, f43: 2345, f60: 2000, f58: '天然气' } };
    const ng = parseEastmoney(ngJson);
    t.equal(ng.code, 'GL_NG0');
    t.equal(ng.price, 2.345);
    t.equal(ng.prevClose, 2.0);

    // GL_NQ0 (divisor: 100)
    const nqJson = { data: { f107: catalog.GL_NQ0.marketId, f57: catalog.GL_NQ0.eastmoneySymbol, f43: 1987650, f60: 1950000, f58: '纳斯达克期货' } };
    const nq = parseEastmoney(nqJson);
    t.equal(nq.code, 'GL_NQ0');
    t.equal(nq.price, 19876.5);
    t.equal(nq.prevClose, 19500);

    // GL_ES0 (divisor: 100)
    const esJson = { data: { f107: catalog.GL_ES0.marketId, f57: catalog.GL_ES0.eastmoneySymbol, f43: 567850, f60: 560000, f58: '标普500期货' } };
    const es = parseEastmoney(esJson);
    t.equal(es.code, 'GL_ES0');
    t.equal(es.price, 5678.5);
    t.equal(es.prevClose, 5600);

    // GL_YM0 (divisor: 1)
    const ymJson = { data: { f107: catalog.GL_YM0.marketId, f57: catalog.GL_YM0.eastmoneySymbol, f43: 41234, f60: 41000, f58: '道琼斯期货' } };
    const ym = parseEastmoney(ymJson);
    t.equal(ym.code, 'GL_YM0');
    t.equal(ym.price, 41234);
    t.equal(ym.prevClose, 41000);

    // GL_A50 (divisor: 10, SGX 0.1 点报价)
    const a50Json = { data: { f107: catalog.GL_A50.marketId, f57: catalog.GL_A50.eastmoneySymbol, f43: 143900, f60: 142710, f58: '富时中国A50' } };
    const a50 = parseEastmoney(a50Json);
    t.equal(a50.code, 'GL_A50');
    t.equal(a50.price, 14390.0);
    t.equal(a50.prevClose, 14271.0);

    // GL_HSI (divisor: 1)
    const hsiJson = { data: { f107: catalog.GL_HSI.marketId, f57: catalog.GL_HSI.eastmoneySymbol, f43: 24701, f60: 24676, f58: '恒生指数期货' } };
    const hsi = parseEastmoney(hsiJson);
    t.equal(hsi.code, 'GL_HSI');
    t.equal(hsi.price, 24701);
    t.equal(hsi.prevClose, 24676);
  });

  QUnit.test('港美股 parseEastmoney div1000 规范化', (t) => {
    // 港股市场 116
    const hkJson = { data: { f107: 116, f57: '00700', f43: 380000, f60: 375000, f58: '腾讯控股' } };
    const hk = parseEastmoney(hkJson);
    t.equal(hk.code, 'hk00700');
    t.equal(hk.type, 'stock_hk');
    t.equal(hk.price, 380.0);
    t.equal(hk.prevClose, 375.0);

    // 美股市场 105
    const usJson = { data: { f107: 105, f57: 'AAPL', f43: 225000, f60: 220000, f58: '苹果' } };
    const us = parseEastmoney(usJson);
    t.equal(us.code, 'usAAPL');
    t.equal(us.type, 'stock_us');
    t.equal(us.price, 225.0);
    t.equal(us.prevClose, 220.0);
  });
});

QUnit.module('Phase 1: parseSinaGlobalFuture 备源解析与基准重绑', () => {
  QUnit.test('解析 15 字段新浪外盘期货，昨结基准重绑且涨跌幅差值 < 0.6pp', (t) => {
    // 新浪真实外盘数据格式：
    // field 0: 当前价, 1: 涨跌额, 2: 买价, 3: 卖价, 4: 最高, 5: 最低, 6: 时间, 7: 昨结, 8: 开盘, 9: 持仓量, 10: 买量, 11: 卖量, 12: 日期, 13: 品种名
    const sample = '103.72,3.72,103.70,103.74,105.00,101.50,22:30:00,100.00,101.00,123456,10,20,2026-09-16,原油连续';
    const quote = parseSinaGlobalFuture('hf_CL', sample);
    t.ok(quote, '解析成功');
    t.equal(quote.code, 'GL_CL0', '规范化为 GL_CL0 代码');
    t.equal(quote.name, '原油连续');
    t.equal(quote.type, 'futures_global');
    t.equal(quote.price, 103.72);
    t.equal(quote.prevClose, 100.0);
    t.equal(quote.open, 101.0);
    t.equal(quote.high, 105.0);
    t.equal(quote.low, 101.5);
    t.equal(quote.change, 3.72);
    t.equal(quote.changePercent, 3.72);
    t.equal(quote.openChangePercent, 1.0);
    t.equal(quote.priceDecimals, 2);
    t.equal(quote.currency, 'USD');
    t.equal(quote.time, '22:30:00');
    t.equal(quote.quoteDate, '20260916');
    t.equal(quote.quoteDate.length, 8, 'quoteDate 必须为 8 位');
    t.equal(quote.updateTime, '20260916223000');
    t.equal(quote.source, 'sina');

    // 验证主备源切换时涨跌幅跳变 < 0.6pp 守卫
    const primaryQuote = { code: 'GL_CL0', price: 103.65, prevClose: 100.0, changePercent: 3.65 };
    t.true(Math.abs(primaryQuote.changePercent - quote.changePercent) < 0.6, '主备源切换涨跌幅跳变绝对差值小于 0.6pp');

    // 验证 applyLiveQuoteToKline 消费 8 位 quoteDate 追加新日线 Bar
    const initialKline = [
      { time: parseBeijingDateTimeToChartSeconds('2026-09-15 15:00:00'), close: 100 }
    ];
    const updated = applyLiveQuoteToKline(initialKline, quote, '1d');
    t.equal(updated.length, 2, 'quoteDate 8位契约驱动追加新日线Bar (条数+1)');
    t.equal(updated[1].close, 103.72);
    t.equal(chartTimeToDate(updated[1].time), '2026-09-16');

    // 验证 parseSinaFuture 分发到 parseSinaGlobalFuture
    const line = `var hq_str_hf_CL="${sample}";`;
    const fromDispatch = parseSinaFuture('hf_CL', line);
    t.equal(fromDispatch.code, 'GL_CL0');
    t.equal(fromDispatch.price, 103.72);
  });

  QUnit.test('解析 15 字段新浪外盘期货（第1字段为空时自动回退为现价与昨结之差）', (t) => {
    const sampleEmptyChange = '103.72,,103.70,103.74,105.00,101.50,22:30:00,100.00,101.00,123456,10,20,2026-09-16,原油连续';
    const quote = parseSinaGlobalFuture('hf_CL', sampleEmptyChange);
    t.ok(quote, '解析成功');
    t.equal(quote.price, 103.72);
    t.equal(quote.prevClose, 100.0);
    t.equal(quote.change, 3.72, '自动推导 change');
    t.equal(quote.changePercent, 3.72, '自动推导 changePercent');
    t.equal(quote.quoteDate, '20260916');
    t.equal(quote.quoteDate.length, 8);
  });
});

QUnit.module('Phase 1: 国内期货时段等价性回归 (RB0/AU0/T0/IF0)', () => {
  QUnit.test('金融期货 T0/IF0 与商品期货 RB0/AU0 关键时间点会话判定', (t) => {
    // 21:30 (夜盘开盘后): RB/AU 交易中, T/IF 闭市无夜盘
    const time2130 = new Date('2026-06-05T21:30:00+08:00');
    t.equal(chinaFuturesStrategy.getSession(time2130, 'RB0'), 'trading', '21:30 RB0 交易中');
    t.equal(chinaFuturesStrategy.getSession(time2130, 'AU0'), 'trading', '21:30 AU0 交易中');
    t.equal(chinaFuturesStrategy.getSession(time2130, 'T0'), 'after-close', '21:30 T0 已收盘');
    t.equal(chinaFuturesStrategy.getSession(time2130, 'IF0'), 'after-close', '21:30 IF0 已收盘');

    // 23:30: RB 23:00 收盘(after-close), AU 交易至 02:30(trading)
    const time2330 = new Date('2026-06-05T23:30:00+08:00');
    t.equal(chinaFuturesStrategy.getSession(time2330, 'RB0'), 'after-close', '23:30 RB0 夜盘已收盘');
    t.equal(chinaFuturesStrategy.getSession(time2330, 'AU0'), 'trading', '23:30 AU0 夜盘交易中');

    // 02:40: AU 02:30 已收盘
    const time0240 = new Date('2026-06-05T02:40:00+08:00');
    t.equal(chinaFuturesStrategy.getSession(time0240, 'AU0'), 'after-close', '02:40 AU0 已收盘');

    // 15:08: RB 15:00 收盘, T 国债期货 15:15 收盘(仍在交易中)
    const time1508 = new Date('2026-06-05T15:08:00+08:00');
    t.equal(chinaFuturesStrategy.getSession(time1508, 'RB0'), 'after-close', '15:08 RB0 已收盘');
    t.equal(chinaFuturesStrategy.getSession(time1508, 'T0'), 'trading', '15:08 T0 仍在交易中');

    // Session ranges active consumption in filterMinuteBarsForTradingDay
    const testBars = [
      { time: parseBeijingDateTimeToChartSeconds('2026-06-05 09:30:00'), close: 3500 },
      { time: parseBeijingDateTimeToChartSeconds('2026-06-05 10:20:00'), close: 3505 }, // break 10:15-10:30
      { time: parseBeijingDateTimeToChartSeconds('2026-06-05 11:00:00'), close: 3510 },
      { time: parseBeijingDateTimeToChartSeconds('2026-06-05 12:00:00'), close: 3515 }, // lunch break
      { time: parseBeijingDateTimeToChartSeconds('2026-06-05 14:00:00'), close: 3520 }
    ];
    const instRb = { symbol: 'rb2610', nightSessionEnd: '23:00' };
    const filtered = filterMinuteBarsForTradingDay(testBars, '2026-06-05', instRb);
    t.equal(filtered.length, 3, '休市间隙分钟Bar被过滤 (10:20 与 12:00)');
    t.true(filtered.some(b => chartSecondsToTime(b.time) === '09:30'));
    t.false(filtered.some(b => chartSecondsToTime(b.time) === '10:20'), '10:20 休市Bar被滤除');
    t.false(filtered.some(b => chartSecondsToTime(b.time) === '12:00'), '12:00 午休Bar被滤除');
  });
});

QUnit.module('Phase 1: 多市场策略派发与语音调度隔离', () => {
  const tradingDates = ['2026-06-05'];

  QUnit.test('resolveSessionStrategy 返回对应市场策略与夏令时判定', (t) => {
    t.equal(resolveSessionStrategy('sh600519').assetType, 'stock_cn');
    t.equal(resolveSessionStrategy('RB0').assetType, 'futures_cn');
    t.equal(resolveSessionStrategy('GL_CL0').assetType, 'futures_global');
    t.equal(resolveSessionStrategy('hk00700').assetType, 'stock_hk');
    t.equal(resolveSessionStrategy('usAAPL').assetType, 'stock_us');

    t.true(isUsDaylightSavingTime(new Date('2026-07-01T12:00:00Z')), '7月为美股夏令时');
    t.false(isUsDaylightSavingTime(new Date('2026-01-01T12:00:00Z')), '1月为美股冬令时');
  });

  QUnit.test('published short sessions and holidays gate regular HK/US equity voice independently', (t) => {
    const fixtures = [
      ['hk00700', '2026-12-24T11:59:00+08:00', true],
      ['hk00700', '2026-12-24T12:00:00+08:00', false],
      ['hk00700', '2026-12-24T15:19:00+08:00', false],
      ['hk00700', '2026-12-31T13:01:00+08:00', false],
      ['hk00700', '2027-02-05T14:00:00+08:00', false],
      ['hk00700', '2026-12-25T10:00:00+08:00', false],
      ['hk00700', '2026-12-23T14:00:00+08:00', true],
      ['usAAPL', '2026-12-24T12:59:00-05:00', true],
      ['usAAPL', '2026-12-24T13:00:00-05:00', false],
      ['usAAPL', '2026-12-24T14:00:00-05:00', false],
      ['usAAPL', '2026-12-25T10:00:00-05:00', false],
      ['usAAPL', '2027-12-24T10:00:00-05:00', false],
      ['usAAPL', '2026-11-27T14:00:00-05:00', false],
      ['usAAPL', '2026-12-23T15:59:00-05:00', true],
      ['usAAPL', '2026-07-06T15:59:00-04:00', true],
      ['usAAPL', '2027-12-31T14:00:00-05:00', true]
    ];
    for (const [code, stamp, eligible] of fixtures) {
      const now = new Date(stamp);
      t.equal(resolveSessionStrategy(code).isTradingNow(now), eligible, `${code} ${stamp}`);
      const schedule = decideVoiceSchedule({ codes: [code], settings: { enabled: true }, now });
      t.equal(schedule.timerShouldRun, eligible, `timer: ${code} ${stamp}`);
      t.true(schedule.enabled, 'an extended-hours subscription keeps the user’s armed preference');
    }
    const afternoon = new Date('2026-12-24T13:30:00+08:00');
    t.equal(hkStockStrategy.getSession(afternoon), 'after-close', 'not a lunch break before a second session');
    t.deepEqual(getVoiceEligibleCodes(['hk00700', 'sh600519'], { enabled: true }, afternoon, ['2026-12-24']),
      ['sh600519'], 'HK closure does not mute another open market');
    t.deepEqual(getVoiceEligibleCodes(['hk00700'], { enabled: false }, afternoon), ['hk00700'], 'manual override unchanged');
  });

  QUnit.test('CME 外盘期货冬夏令时结算窗口判定', (t) => {
    // 夏令时（如 7 月某周三）：05:00 - 06:00 为休市结算，06:30 为交易中
    const summerBreak = new Date('2026-07-08T05:30:00+08:00');
    const summerTrade = new Date('2026-07-08T06:30:00+08:00');
    t.false(globalFuturesStrategy.isTradingNow(summerBreak), '夏令时 05:30 结算休市');
    t.true(globalFuturesStrategy.isTradingNow(summerTrade), '夏令时 06:30 正常交易');

    // 冬令时（如 1 月某周三）：06:00 - 07:00 为休市结算，05:30 为交易中
    const winterTrade = new Date('2026-01-07T05:30:00+08:00');
    const winterBreak = new Date('2026-01-07T06:30:00+08:00');
    t.true(globalFuturesStrategy.isTradingNow(winterTrade), '冬令时 05:30 正常交易');
    t.false(globalFuturesStrategy.isTradingNow(winterBreak), '冬令时 06:30 结算休市');
  });

  QUnit.test('混合资产时段隔离：22:00 A 股收盘不触发全局 autoStop，外盘正常播报', (t) => {
    const list = ['sh600519', 'GL_CL0'];
    const time2200 = new Date('2026-06-05T22:00:00+08:00');
    const settings = {
      enabled: true,
      smartSchedule: { enabled: true, autoStopAfterClose: true, pauseLunchBreak: true }
    };
    const previous = { timerShouldRun: true, eligibleCodes: ['sh600519', 'GL_CL0'] };
    const eligible = getVoiceEligibleCodes(list, settings.smartSchedule, time2200, tradingDates);
    t.true(eligible.includes('GL_CL0'), '22:00 GL_CL0 处于交易时段');
    t.false(eligible.includes('sh600519'), '22:00 A 股已收盘');

    const next = decideVoiceSchedule({
      codes: list,
      settings,
      now: time2200,
      tradingDates,
      previous
    });

    // 含有外盘标的时，绝不得因 A 股收盘而停播
    t.equal(next.enabled, true, '含有外盘标的时 22:00 保持 enabled');
    t.true(next.eligibleCodes.includes('GL_CL0'), 'GL_CL0 保持播报资格');
    t.true(next.timerShouldRun, '定时器继续保持运行');
    t.equal(next.transitionNotice, null, '混合标的在 22:00 不得触发收盘提示');
  });

  QUnit.test('混合资产时段隔离：16:00 A 股收盘不触发全局 autoStop，外盘保持运行', (t) => {
    const list = ['sh600519', 'GL_HSI'];
    const time1600 = new Date('2026-06-05T16:00:00+08:00');
    const settings = {
      enabled: true,
      smartSchedule: { enabled: true, autoStopAfterClose: true, pauseLunchBreak: true }
    };
    const previous = { timerShouldRun: true, eligibleCodes: ['sh600519', 'GL_HSI'] };
    const eligible = getVoiceEligibleCodes(list, settings.smartSchedule, time1600, tradingDates);
    t.true(eligible.includes('GL_HSI'), '16:00 GL_HSI 处于交易时段');
    t.false(eligible.includes('sh600519'), '16:00 A 股已收盘');

    const next = decideVoiceSchedule({
      codes: list,
      settings,
      now: time1600,
      tradingDates,
      previous
    });

    t.equal(next.enabled, true, '含有外盘标的时 16:00 保持 enabled');
    t.true(next.eligibleCodes.includes('GL_HSI'), 'GL_HSI 保持播报资格');
    t.true(next.timerShouldRun, '定时器继续保持运行');
    t.equal(next.transitionNotice, null, '混合标的在 16:00 不得触发全局已收盘提示');
  });

  QUnit.test('纯 A 股标的 16:00 正常触发收盘停播', (t) => {
    const list = ['sh600519'];
    const time1600 = new Date('2026-06-05T16:00:00+08:00');
    const settings = {
      enabled: true,
      smartSchedule: { enabled: true, autoStopAfterClose: true, pauseLunchBreak: true }
    };
    const previous = { timerShouldRun: true, eligibleCodes: ['sh600519'] };
    const next = decideVoiceSchedule({
      codes: list,
      settings,
      now: time1600,
      tradingDates,
      previous
    });

    t.equal(next.enabled, false, '纯 A 股标的 16:00 触发停播 enabled=false');
    t.equal(next.transitionNotice, '已收盘');
  });

  QUnit.test('午休防误关：12:00 A 股午休暂停但不永久停播', (t) => {
    const list = ['sh600519'];
    const time1200 = new Date('2026-06-05T12:00:00+08:00');
    const settings = {
      enabled: true,
      smartSchedule: { enabled: true, autoStopAfterClose: true, pauseLunchBreak: true }
    };
    const previous = { timerShouldRun: true, eligibleCodes: ['sh600519'] };
    const next = decideVoiceSchedule({
      codes: list,
      settings,
      now: time1200,
      tradingDates,
      previous
    });

    t.equal(next.enabled, true, '12:00 午休不得永久停播 (enabled 保持 true)');
    t.equal(next.transitionNotice, '中午休市');
    t.equal(next.pauseReason, 'break');
  });
});

QUnit.module('Phase 1: TTS 与 Alert 格式化防元单位断言', () => {
  QUnit.test('国际期货与港美股 TTS 播报货币单位准确', (t) => {
    // 国际期货：不带“元”
    const glQuote = { code: 'GL_CL0', name: '纽约原油', price: 103.72, changePercent: 3.72, type: 'futures_global' };
    const glSpeech = formatQuoteSpeech(glQuote);
    t.true(glSpeech.includes('103.72'), '含价格数值');
    t.false(glSpeech.includes('元'), '期货价格严格不带“元”');

    // 港股：带“港币”
    const hkQuote = { code: 'hk00700', name: '腾讯控股', price: 380.0, changePercent: 1.5, type: 'stock_hk' };
    const hkSpeech = formatQuoteSpeech(hkQuote);
    t.true(hkSpeech.includes('港币'), '港股带港币单位');

    // 美股：带“美元”
    const usQuote = { code: 'usAAPL', name: '苹果', price: 225.0, changePercent: -0.8, type: 'stock_us' };
    const usSpeech = formatQuoteSpeech(usQuote);
    t.true(usSpeech.includes('美元'), '美股带美元单位');

    // A 股：带“元”
    const cnQuote = { code: 'sh600519', name: '贵州茅台', price: 1600.0, changePercent: 0.5, type: 'stock' };
    const cnSpeech = formatQuoteSpeech(cnQuote);
    t.true(cnSpeech.includes('元'), 'A股带元单位');
  });

  QUnit.test('Alert 弹窗/TTS 无元单位格式化', (t) => {
    const glQuote = { code: 'GL_CL0', name: '纽约原油', price: 103.72, changePercent: 3.72, type: 'futures_global' };
    const alertMsg = formatAlertMessage(glQuote, 'up', 3.0);
    t.true(alertMsg.includes('103.72'), '含价格数值');
    t.false(alertMsg.includes('元'), 'Alert 国际期货严格不带“元”');
  });
});

QUnit.module('Phase 1: 智能搜索联想与 hf_* 彻底隔离', (hooks) => {
  let index;

  hooks.before(() => {
    index = createStockSearchIndex({ items: [] });
  });

  QUnit.test('国际期货按代码、品种、中文、拼音联想命中', (t) => {
    const resCl0 = searchStocks('CL0', { index });
    t.true(resCl0.items.length > 0, 'CL0 命中');
    t.equal(resCl0.items[0].code, 'GL_CL0');

    const resGlCl = searchStocks('GL_CL0', { index });
    t.equal(resGlCl.items[0].code, 'GL_CL0');

    const resYuanyou = searchStocks('美原油', { index });
    t.ok(resYuanyou.items.find((it) => it.code === 'GL_CL0'), '美原油 命中 GL_CL0');

    const resA50 = searchStocks('A50', { index });
    t.ok(resA50.items.find((it) => it.code === 'GL_A50'), 'A50 命中 GL_A50');

    const resHsi = searchStocks('恒指', { index });
    t.ok(resHsi.items.find((it) => it.code === 'GL_HSI'), '恒指 命中 GL_HSI');
  });

  QUnit.test('全局搜索候选项与内部 hf_* 集合完全不相交且注入条目被过滤 (∩ ^hf_ = ∅)', (t) => {
    const injectedIndex = createStockSearchIndex({
      items: [
        { c: 'hf_CL', n: '原油测试' },
        { c: 'hf_SI', n: '白银测试' }
      ]
    });
    const resInjected = searchStocks('hf_CL', { index: injectedIndex });
    t.equal(resInjected.items.length, 0, '注入的 hf_ 条目被坚决排除');

    const queries = ['cl', 'si', 'gc', 'hg', 'ng', 'nq', 'es', 'ym', 'a50', 'hsi', 'hf_cl', 'hf_si'];
    for (const q of queries) {
      const res = searchStocks(q, { index });
      for (const item of res.items) {
        t.false(/^hf_/i.test(item.code), `候选项代码 "${item.code}" 不得以 hf_ 开头`);
        t.false(/^hf_/i.test(item.displayCode), `候选项展示代码 "${item.displayCode}" 不得以 hf_ 开头`);
      }
    }
  });
});

QUnit.module('Phase 1: fetchQuotes 跨市场行情路由与聚合', (hooks) => {
  let originalFetch;
  hooks.beforeEach(() => { originalFetch = globalThis.fetch; });
  hooks.afterEach(() => { globalThis.fetch = originalFetch; });

  QUnit.test('fetchQuotes 能够正确分发外盘期货 (Eastmoney) 与港美股 (Tencent)', async (t) => {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('secid=102.CL00Y') || target.includes('/api/eastmoney/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { f107: 102, f57: 'CL00Y', f43: 10372, f60: 10000, f58: '纽约原油' }
          })
        };
      }
      if (target.includes('/api/tencent/')) {
        const hkRow = 'v_r_hk00700="100~腾讯控股~00700~380.00~375.00~378.00~200~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20260916100000~5.00~1.33~382.00~374.00~0/200/4000~"';
        const usRow = 'v_usAAPL="200~苹果~AAPL~225.00~220.00~222.00~500~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20260916100000~5.00~2.27~226.00~221.00~0/500/10000~"';
        const payload = `${hkRow}\n${usRow}`;
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new TextEncoder().encode(payload).buffer
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const res = await fetchQuotes(['GL_CL0', 'hk00700', 'usAAPL']);
    t.equal(res.quotes.length, 3, '成功获取全部 3 个跨市场标的');
    t.deepEqual(res.failedCodes, [], '无失败代码');

    const cl = res.quotes.find((q) => q.code === 'GL_CL0');
    t.ok(cl, '包含 GL_CL0');
    t.equal(cl.price, 103.72);
    t.equal(cl.type, 'futures_global');

    const hk = res.quotes.find((q) => q.code === 'hk00700');
    t.ok(hk, '包含 hk00700');
    t.equal(hk.price, 380.0);
    t.equal(hk.type, 'stock_hk');

    const us = res.quotes.find((q) => q.code === 'usAAPL');
    t.ok(us, '包含 usAAPL');
    t.equal(us.price, 225.0);
    t.equal(us.type, 'stock_us');
  });
});

QUnit.module('Phase 1: 策略对象单例与同一性断言', () => {
  QUnit.test('resolveSessionStrategy 返回模块级单例对象且同一性成立', (t) => {
    t.strictEqual(resolveSessionStrategy('GL_CL0'), globalFuturesStrategy, 'GL_CL0 单例同一性');
    t.strictEqual(resolveSessionStrategy('hf_CL'), globalFuturesStrategy, 'hf_CL 备源单例同一性');
    t.strictEqual(resolveSessionStrategy('hf_SI'), globalFuturesStrategy, 'hf_SI 备源单例同一性');
    t.strictEqual(resolveSessionStrategy('sh600519'), chinaStockStrategy, 'A股单例同一性');
    t.strictEqual(resolveSessionStrategy('RB0'), chinaFuturesStrategy, '国内期货单例同一性');
    t.strictEqual(resolveSessionStrategy('hk00700'), hkStockStrategy, '港股单例同一性');
    t.strictEqual(resolveSessionStrategy('usAAPL'), usStockStrategy, '美股单例同一性');
  });
});

QUnit.module('Phase 1: 跨午夜分时交易日归并与单一归属断言 (P2-1, P2-2)', () => {
  QUnit.test('GL_CL0 跨午夜 1381 根分时在 date=T 完整保留，在 date=T+1 返回 0 根', (t) => {
    // 构造 2026-09-16 交易日的 1381 根分时：
    // 2026-09-16 06:00 至 2026-09-17 05:00 (含跨午夜 00:00-05:00 301根)
    const items = [];
    const startSec = parseBeijingDateTimeToChartSeconds('2026-09-16 06:00:00');
    for (let i = 0; i < 1381; i++) {
      items.push({
        time: startSec + i * 60,
        price: 100 + i * 0.01,
        close: 100 + i * 0.01
      });
    }

    // 1. filterKlineItemsByDate 单日提取
    const filteredT = filterKlineItemsByDate(items, '2026-09-16', 'GL_CL0');
    t.equal(filteredT.length, 1381, 'date=2026-09-16 完整保留 1381 根（含跨午夜至次日晨 05:00）');

    const filteredTPlus1 = filterKlineItemsByDate(items, '2026-09-17', 'GL_CL0');
    t.equal(filteredTPlus1.length, 0, 'date=2026-09-17 严格返回 0 根（不得发生并集泄漏）');

    // 2. filterIntradaySessions 服务端过滤
    const intradayT = filterIntradaySessions({ items }, '2026-09-16', 'GL_CL0');
    t.equal(intradayT.items.length, 1381, '服务端分时 date=2026-09-16 完整保留 1381 根');

    const intradayTPlus1 = filterIntradaySessions({ items }, '2026-09-17', 'GL_CL0');
    t.equal(intradayTPlus1.items.length, 0, '服务端分时 date=2026-09-17 严格返回 0 根');

    // 3. parseEastmoneyTrends 趋势解析
    const trendsRows = items.map(it => {
      const dt = chartSecondsToDate(it.time) + ' ' + chartSecondsToTime(it.time);
      return `${dt},${it.price},${it.price},${it.price},${it.price},100,1000,${it.price}`;
    });
    const parsedT = parseEastmoneyTrends({ data: { trends: trendsRows, preClose: 100 } }, { code: 'GL_CL0', date: '2026-09-16' });
    t.equal(parsedT.items.length, 1381, 'parseEastmoneyTrends date=2026-09-16 获得 1381 根');

    const parsedTPlus1 = parseEastmoneyTrends({ data: { trends: trendsRows, preClose: 100 } }, { code: 'GL_CL0', date: '2026-09-17' });
    t.equal(parsedTPlus1.items.length, 0, 'parseEastmoneyTrends date=2026-09-17 严格获得 0 根');
  });
});

QUnit.module('Phase 1: _resolveRowTradingDay 与 globalFuturesStrategy.getTradingDay 策略一致性 (P3-1)', () => {
  QUnit.test('夏令时与冬令时结算断档边界完全吻合', (t) => {
    // 夏令时 (DST): 2026-07-15 05:30 (breakEnd 为 06:00，05:30 属前一交易日 2026-07-14)
    const summerMorningSec = parseBeijingDateTimeToChartSeconds('2026-07-15 05:30:00');
    t.equal(
      _resolveRowTradingDay(summerMorningSec, 'GL_CL0'),
      globalFuturesStrategy.getTradingDay(summerMorningSec),
      '夏令时 05:30 交易日归属一致'
    );
    t.equal(_resolveRowTradingDay(summerMorningSec, 'GL_CL0'), '2026-07-14');

    // 夏令时 06:30 (已过 06:00，属当天 2026-07-15)
    const summerAfterSec = parseBeijingDateTimeToChartSeconds('2026-07-15 06:30:00');
    t.equal(
      _resolveRowTradingDay(summerAfterSec, 'GL_CL0'),
      globalFuturesStrategy.getTradingDay(summerAfterSec),
      '夏令时 06:30 交易日归属一致'
    );
    t.equal(_resolveRowTradingDay(summerAfterSec, 'GL_CL0'), '2026-07-15');

    // 冬令时 (Non-DST): 2026-12-15 06:30 (breakEnd 为 07:00，06:30 仍属前一交易日 2026-12-14)
    const winterMorningSec = parseBeijingDateTimeToChartSeconds('2026-12-15 06:30:00');
    t.equal(
      _resolveRowTradingDay(winterMorningSec, 'GL_CL0'),
      globalFuturesStrategy.getTradingDay(winterMorningSec),
      '冬令时 06:30 交易日归属一致'
    );
    t.equal(_resolveRowTradingDay(winterMorningSec, 'GL_CL0'), '2026-12-14');

    // 冬令时 07:30 (已过 07:00，属当天 2026-12-15)
    const winterAfterSec = parseBeijingDateTimeToChartSeconds('2026-12-15 07:30:00');
    t.equal(
      _resolveRowTradingDay(winterAfterSec, 'GL_CL0'),
      globalFuturesStrategy.getTradingDay(winterAfterSec),
      '冬令时 07:30 交易日归属一致'
    );
    t.equal(_resolveRowTradingDay(winterAfterSec, 'GL_CL0'), '2026-12-15');
  });
});

QUnit.module('historical intraday session dates', () => {
  QUnit.test('historical US and global futures bars use their own daylight-saving season', (t) => {
    const cases = [
      ['GL_CL0', '2026-07-15', '2026-07-15 06:30', 1, 'summer global future opening'],
      ['GL_CL0', '2026-12-14', '2026-12-15 06:30', 0, 'winter global future settlement break'],
      ['usAAPL', '2026-07-15', '2026-07-15 21:45', 1, 'summer US stock opening'],
      ['usAAPL', '2026-12-15', '2026-12-15 21:45', 0, 'winter US stock pre-open'],
      ['sh600519', '2026-07-15', '2026-07-15 09:30', 1, 'China stock session unaffected']
    ];
    for (const [code, date, time, expected, label] of cases) {
      const item = { time: parseBeijingDateTimeToChartSeconds(time), close: 1 };
      t.equal(filterIntradaySessions({ items: [item] }, date, code).items.length, expected, label);
      t.equal(_isTradingSessionTime(item.time, code), expected === 1, `${label} client fallback`);
    }
  });

  QUnit.test('Beijing midnight does not archive an active US or global futures trading day', (t) => {
    const duringUsSession = new Date('2026-07-15T17:00:00Z'); // Beijing 07-16 01:00; New York 07-15 13:00.
    t.false(isHistoricalIntradayDate('20260715', 'usAAPL', duringUsSession));
    t.false(isHistoricalIntradayDate('20260715', 'GL_CL0', duringUsSession));
    t.true(isHistoricalIntradayDate('20260715', 'sh600519', duringUsSession));

    const nextSession = new Date('2026-07-16T13:00:00Z');
    t.true(isHistoricalIntradayDate('20260715', 'usAAPL', nextSession));
    t.true(isHistoricalIntradayDate('20260715', 'GL_CL0', nextSession));
  });

  QUnit.test('US and Hong Kong closing archives use their own market close', (t) => {
    const bar = (time) => ({ time: parseBeijingDateTimeToChartSeconds(time), close: 1 });
    const us = { code: 'usAAPL', items: [bar('2026-11-20 22:31'), bar('2026-11-21 04:59')] };
    t.true(isHistoricalSnapshotComplete(Date.parse('2026-11-21T05:10:00+08:00'), '2026-11-20', us, 'usAAPL'),
      'normal full US session is a complete archive');
    t.false(isHistoricalSnapshotComplete(Date.parse('2026-11-21T03:00:00+08:00'), '2026-11-20',
      { code: 'usAAPL', items: [bar('2026-11-20 22:31'), bar('2026-11-21 02:59')] }, 'usAAPL'),
    'US mid-session snapshot is incomplete');

    const hkPartial = { code: 'hk00700', items: [bar('2026-11-20 09:31'), bar('2026-11-20 15:00')] };
    t.false(isHistoricalSnapshotComplete(Date.parse('2026-11-20T15:10:00+08:00'), '2026-11-20', hkPartial, 'hk00700'),
      'Hong Kong remains open after A-share close');
    const hkFull = { code: 'hk00700', items: [bar('2026-11-20 09:31'), bar('2026-11-20 16:00')] };
    t.true(isHistoricalSnapshotComplete(Date.parse('2026-11-20T16:10:00+08:00'), '2026-11-20', hkFull, 'hk00700'),
      'full Hong Kong session is complete');
  });
});

QUnit.module('Phase 1: 全链路小数位数消费 (P3-2)', () => {
  QUnit.test('GL_HG0 4位, GL_GC0 1位, GL_YM0/GL_HSI 0位, GL_SI0 3位精度在 TTS/Alert/导出中精确对齐', (t) => {
    const quotes = [
      { code: 'GL_HG0', name: '纽约铜', price: 6.44, changePercent: 1.0, priceDecimals: 4, type: 'futures_global' },
      { code: 'GL_GC0', name: '纽约黄金', price: 2750.5, changePercent: 1.0, priceDecimals: 1, type: 'futures_global' },
      { code: 'GL_YM0', name: '道琼斯期货', price: 43500, changePercent: 1.0, priceDecimals: 0, type: 'futures_global' },
      { code: 'GL_HSI', name: '恒指期货', price: 24688, changePercent: 1.0, priceDecimals: 0, type: 'futures_global' },
      { code: 'GL_SI0', name: '白银期货', price: 34.567, changePercent: 1.0, priceDecimals: 3, type: 'futures_global' }
    ];

    // 1. TTS 精度断言
    t.true(formatQuoteSpeech(quotes[0]).includes('6.4400'), 'GL_HG0 4位小数 TTS');
    t.true(formatQuoteSpeech(quotes[1]).includes('2750.5'), 'GL_GC0 1位小数 TTS');
    t.false(formatQuoteSpeech(quotes[1]).includes('2750.50'), 'GL_GC0 不得补多余的0');
    t.true(formatQuoteSpeech(quotes[2]).includes('43500'), 'GL_YM0 0位小数 TTS');
    t.false(formatQuoteSpeech(quotes[2]).includes('43500.'), 'GL_YM0 不得带小数点');
    t.true(formatQuoteSpeech(quotes[3]).includes('24688'), 'GL_HSI 0位小数 TTS');
    t.false(formatQuoteSpeech(quotes[3]).includes('24688.'), 'GL_HSI 不得带小数点');
    t.true(formatQuoteSpeech(quotes[4]).includes('34.567'), 'GL_SI0 3位小数 TTS');

    // 2. Alert 精度断言
    t.true(formatAlertMessage(quotes[0], 'up', 1.0).includes('6.4400'), 'GL_HG0 4位小数 Alert');
    t.true(formatAlertMessage(quotes[1], 'up', 1.0).includes('2750.5'), 'GL_GC0 1位小数 Alert');
    t.false(formatAlertMessage(quotes[1], 'up', 1.0).includes('2750.50'), 'GL_GC0 Alert 不带多余0');
    t.true(formatAlertMessage(quotes[2], 'up', 1.0).includes('43500'), 'GL_YM0 0位小数 Alert');
    t.true(formatAlertMessage(quotes[3], 'up', 1.0).includes('24688'), 'GL_HSI 0位小数 Alert');
    t.true(formatAlertMessage(quotes[4], 'up', 1.0).includes('34.567'), 'GL_SI0 3位小数 Alert');

    // 3. 导出 CSV 精度断言
    const qMap = new Map(quotes.map(q => [q.code, q]));
    const csv = buildExportCsv(quotes.map(q => q.code), qMap);
    t.true(csv.includes(',6.4400,'), 'CSV 含 6.4400');
    t.true(csv.includes(',2750.5,'), 'CSV 含 2750.5');
    t.true(csv.includes(',43500,'), 'CSV 含 43500');
    t.true(csv.includes(',24688,'), 'CSV 含 24688');
    t.true(csv.includes(',34.567,'), 'CSV 含 34.567');
  });
});

QUnit.module('Phase 1: 美股市场号动态探测与降级 (P3-3)', () => {
  QUnit.test('未收录美股符号降级为 null，设置缓存后正确解析', (t) => {
    t.equal(toEastmoneySecId('usBA'), null, '未收录美股符号降级为 null');
    setUsMarketId('BA', '106');
    t.equal(toEastmoneySecId('usBA'), '106.BA', '写入缓存后解析出 106.BA');
  });
});

QUnit.module('Phase 1: 代理出网兜底与 push2delay 轮转 (P2-3)', () => {
  QUnit.test('代理路由包含 push2delay 候选主机', (t) => {
    const target = resolveProxyTarget('/api/eastmoney/test');
    t.ok(target, '成功解析东财代理目标');
    t.true(Array.isArray(target.urls), 'target.urls 为数组');
    t.true(target.urls.some(u => u.includes('push2delay.eastmoney.com')), '包含 push2delay.eastmoney.com 兜底主机');
  });
});

QUnit.module('Phase 1: 外盘分时完整性判据品种级覆盖 (Round 3 P2-1 & P3-1)', () => {
  QUnit.test('GL_HSI 完成交易日归档 (末根 03:00) 判定为完整归档 (P2-1)', (t) => {
    // 恒指交易日 2026-09-16，首根 09:15，末根次日 03:00，次日 10:00 生成
    const items = [
      { time: parseBeijingDateTimeToChartSeconds('2026-09-16 09:15:00'), close: 17500 },
      ...Array.from({ length: 598 }, (_, i) => ({
        time: parseBeijingDateTimeToChartSeconds('2026-09-16 09:16:00') + i * 60,
        close: 17500
      })),
      { time: parseBeijingDateTimeToChartSeconds('2026-09-17 03:00:00'), close: 17600 }
    ];
    const genAt = new Date('2026-09-17T10:00:00+08:00').getTime();
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-09-16', { code: 'GL_HSI', items }, 'GL_HSI');
    t.true(isComplete, 'GL_HSI 完成交易日 (末根 03:00, n=600) 归档完整');
  });

  QUnit.test('GL_A50 冬令时样本 (末根 05:15, isUsDaylightSavingTime=false) 判定为完整归档 (P2-1)', (t) => {
    // A50 冬令时 2026-01-15，首根 09:00，末根次日 05:15，次日 10:00 生成
    const genAt = new Date('2026-01-16T10:00:00+08:00').getTime();
    t.false(isUsDaylightSavingTime(new Date(genAt)), '验证 1 月 16 日处于美股冬令时');
    const items = [
      { time: parseBeijingDateTimeToChartSeconds('2026-01-15 09:00:00'), close: 12000 },
      ...Array.from({ length: 900 }, (_, i) => ({
        time: parseBeijingDateTimeToChartSeconds('2026-01-15 09:01:00') + i * 60,
        close: 12000
      })),
      { time: parseBeijingDateTimeToChartSeconds('2026-01-16 05:15:00'), close: 12100 }
    ];
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-01-15', { code: 'GL_A50', items }, 'GL_A50');
    t.true(isComplete, 'GL_A50 冬令时样本 (末根 05:15) 归档完整');
  });

  QUnit.test('GL_A50 缺头归档 (首根 16:46, 缺日盘) 判定为不完整归档 (P3-1)', (t) => {
    // A50 截断样本：首根 16:46，末根 05:15，缺少 09:00-16:35 日盘
    const genAt = new Date('2026-09-17T10:00:00+08:00').getTime();
    const items = [
      { time: parseBeijingDateTimeToChartSeconds('2026-09-16 16:46:00'), close: 12000 },
      ...Array.from({ length: 733 }, (_, i) => ({
        time: parseBeijingDateTimeToChartSeconds('2026-09-16 16:47:00') + i * 60,
        close: 12000
      })),
      { time: parseBeijingDateTimeToChartSeconds('2026-09-17 05:15:00'), close: 12100 }
    ];
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-09-16', { code: 'GL_A50', items }, 'GL_A50');
    t.false(isComplete, 'GL_A50 头部被截断 (first=16:46, 缺日盘) 必须判定为不完整归档');
  });

  QUnit.test('GL_A50 首根完整归档 (首根 09:00, 末根 05:15) 正常判定为完整归档 (P3-1 对照)', (t) => {
    const genAt = new Date('2026-09-17T10:00:00+08:00').getTime();
    const items = [
      { time: parseBeijingDateTimeToChartSeconds('2026-09-16 09:00:00'), close: 12000 },
      ...Array.from({ length: 1100 }, (_, i) => ({
        time: parseBeijingDateTimeToChartSeconds('2026-09-16 09:01:00') + i * 60,
        close: 12000
      })),
      { time: parseBeijingDateTimeToChartSeconds('2026-09-17 05:15:00'), close: 12100 }
    ];
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-09-16', { code: 'GL_A50', items }, 'GL_A50');
    t.true(isComplete, 'GL_A50 首根完整 (first=09:00, last=05:15, n=1102) 判定为完整归档');
  });
});

QUnit.module('Phase 1: CME 跨夏令时切换周五完整归档在切换前后生成判定 (Round 4 P3-1)', () => {
  // 1. 春令时切换周末前周五（冬令时会话，2026-03-06）：
  // 首根 2026-03-06 07:00 (420 min)，末根 2026-03-07 05:59 (359 min)，共 1379 根
  const winterFridayItems = [
    { time: parseBeijingDateTimeToChartSeconds('2026-03-06 07:00:00'), close: 70 },
    ...Array.from({ length: 1377 }, (_, i) => ({
      time: parseBeijingDateTimeToChartSeconds('2026-03-06 07:01:00') + i * 60,
      close: 70
    })),
    { time: parseBeijingDateTimeToChartSeconds('2026-03-07 05:59:00'), close: 71 }
  ];

  // 2. 秋令时切换周末前周五（夏令时会话，2026-10-30）：
  // 首根 2026-10-30 06:00 (360 min)，末根 2026-10-31 05:00 (300 min)，共 1380 根
  const summerFridayItems = [
    { time: parseBeijingDateTimeToChartSeconds('2026-10-30 06:00:00'), close: 80 },
    ...Array.from({ length: 1378 }, (_, i) => ({
      time: parseBeijingDateTimeToChartSeconds('2026-10-30 06:01:00') + i * 60,
      close: 80
    })),
    { time: parseBeijingDateTimeToChartSeconds('2026-10-31 05:00:00'), close: 81 }
  ];

  QUnit.test('春令时切换前周五冬令时会话在切换前 (EST) 生成判定为完整', (t) => {
    const genAt = new Date('2026-03-07T08:00:00+08:00').getTime();
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-03-06', { code: 'GL_CL0', items: winterFridayItems }, 'GL_CL0');
    t.true(isComplete, '春令时切换前生成归档完整 (EST -> EST)');
  });

  QUnit.test('春令时切换前周五冬令时会话在切换后 (EDT) 生成依然判定为完整 (P3-1 核心闭环)', (t) => {
    const genAt = new Date('2026-03-09T10:00:00+08:00').getTime();
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-03-06', { code: 'GL_CL0', items: winterFridayItems }, 'GL_CL0');
    t.true(isComplete, '春令时切换后生成归档依然完整 (EST 会话不受 EDT genAt 误判)');
  });

  QUnit.test('秋令时切换前周五夏令时会话在切换前 (EDT) 生成判定为完整', (t) => {
    const genAt = new Date('2026-10-31T08:00:00+08:00').getTime();
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-10-30', { code: 'GL_CL0', items: summerFridayItems }, 'GL_CL0');
    t.true(isComplete, '秋令时切换前生成归档完整 (EDT -> EDT)');
  });

  QUnit.test('秋令时切换前周五夏令时会话在切换后 (EST) 生成依然判定为完整 (P3-1 核心闭环)', (t) => {
    const genAt = new Date('2026-11-02T10:00:00+08:00').getTime();
    const isComplete = isHistoricalSnapshotComplete(genAt, '2026-10-30', { code: 'GL_CL0', items: summerFridayItems }, 'GL_CL0');
    t.true(isComplete, '秋令时切换后生成归档依然完整 (EDT 会话不受 EST genAt 误判)');
  });
});



