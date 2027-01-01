// Opening-call volume ratios are a local private analysis only. No network or raw
// quote persistence occurs here. Approved source archives keep true totals and
// first-minute estimates separate; an estimate cannot silently become a total.
import { getBeijingDate, chartSecondsToTime, chartTimeToDate } from '../time.js';

const STOCK = /^(?:sh(?:600|601|603|605|688|689)\d{3}|sz(?:000|001|002|003|300|301|302)\d{3}|bj(?:43|83|87|88|92)\d{4})$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
export const isAuctionStock = code => typeof code === 'string' && STOCK.test(code);

// Verified closed-day samples: normal Shanghai/Shenzhen stocks and BSE
// use lots in Tencent quote/minute data; 688 STAR uses shares in both.
// 689 CDR remains unverified: same-series historical ratios still cancel
// units, but do not mix snapshot/minute source types for those codes.
export function tencentAuctionVolumeUnit(code) {
  if(!isAuctionStock(code)||code.startsWith('sh689'))return null;
  return code.startsWith('sh688')?'share':'lot';
}

function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const dt = new Date(day + 'T00:00:00Z');
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === day;
}

export function monitorAuctionDate(now, dates, verified) {
  const today = getBeijingDate(now);
  if (!verified || !Array.isArray(dates) || !dates.length || today < dates[0] || today > dates.at(-1)) return today;
  // If today is a confirmed holiday, show the most recent exchange day, not
  // an older date selected merely because a file happened to be available.
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= today) return dates[i];
  return today;
}

function validateRecord(open, reference, day, now) {
  if (open === null || open === undefined || open.status === 'missing') return null;
  if (open.privateAnalysisPermitted !== true || typeof open.providerId !== 'string' || !ID.test(open.providerId) ||
      typeof open.authorizationRef !== 'string' || !ID.test(open.authorizationRef) ||
      open.precision !== 'as-reported' ||
      typeof open.volume !== 'number' || !Number.isFinite(open.volume) || open.volume < 0 ||
      !['share', 'lot'].includes(open.unit) ||
      (open.unit === 'share' ? !Number.isSafeInteger(open.volume) :
        !Number.isSafeInteger(Math.round(open.volume * 100)) || Math.abs(open.volume * 100 - Math.round(open.volume * 100)) > 1e-6) ||
      typeof open.capturedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(open.capturedAt) ||
      !Number.isFinite(Date.parse(open.capturedAt)) || Date.parse(open.capturedAt) > now.getTime() ||
      Date.parse(open.capturedAt) < Date.parse(day + (reference?'T09:30:00+08:00':'T09:26:00+08:00'))) {
    throw new Error('竞价资料来源、日期、私人分析许可或成交量不完整');
  }
  if (reference) {
    if (open.status !== 'reference' || open.volume <= 0 || open.slot !== '09:30-first' ||
        typeof open.series !== 'string' || !ID.test(open.series)) throw new Error('不可将未确认的量当作开盘分钟参考');
  } else if (!(open.status === 'reported' && open.volume > 0 || open.status === 'no-execution' && open.volume === 0) ||
      (open.time !== null && open.time !== undefined && !/^09:25:[0-5]\d$/.test(open.time))) {
    throw new Error('仅接受明确的最终开盘竞价成交量或明确无成交');
  }
  return {
    status: open.status, providerId: open.providerId, unit: open.unit, volume: open.volume,
    series: reference ? open.series : null
  };
}

function parsePrivateFile(file, now) {
  const reference = file?.kind === 'opening-minute-reference-v1';
  if (file?.schemaVersion !== 1 || (!reference && file.kind !== 'final-auction-archive-v1') ||
      file.privateUseOnly !== true || !validDay(file.tradeDate) || !validDay(file.previousTradingDate) ||
      file.tradeDate > getBeijingDate(now) || file.previousTradingDate >= file.tradeDate ||
      !Array.isArray(file.records)) throw new Error('需要含交易日及前一交易日的私人授权竞价日档案');
  const parsed = new Map();
  const seen = new Set();
  for (const row of file.records) {
    if (!row || !isAuctionStock(row.code) || seen.has(row.code)) throw new Error('竞价档案股票代码重复或无效');
    seen.add(row.code);
    const value = validateRecord(row.open, reference, file.tradeDate, now);
    if (value) parsed.set(row.code, value);
  }
  return { day: file.tradeDate, prev: file.previousTradingDate, reference, records: parsed };
}

function compatible(a,b) {
  return a && b && a.providerId === b.providerId && a.unit === b.unit && a.series === b.series;
}

export function createOpeningAuctionBook() {
  const days = new Map();
  function importFiles(files, now = new Date()) {
    const staged = new Map(days);
    let changed = false;
    for (const file of files) {
      const p = parsePrivateFile(file, now);
      const saved = staged.get(p.day);
      if (saved && saved.prev !== p.prev) throw new Error('前一交易日记录冲突，原资料保留');
      const old = saved || { prev: p.prev, actual: new Map(), reference: new Map() };
      const k = p.reference ? 'reference' : 'actual';
      const rows = new Map(old[k]);
      for (const [code, value] of p.records) {
        const existing = rows.get(code);
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(value)) throw new Error('竞价资料存在冲突，原资料保留');
        } else { rows.set(code, value); changed = true; }
      }
      if (!saved) changed = true;
      staged.set(p.day, { ...old, [k]: rows });
    }
    for (const [key, value] of staged) days.set(key, value);
    return changed;
  }
  function lookupFor(day, dates = [], verified = false) {
    const current = days.get(day), previous = current && days.get(current.prev);
    if (!current || !previous) return () => null;
    if (verified && dates.length && day >= dates[0] && day <= dates.at(-1)) {
      const i = dates.indexOf(day);
      if (i < 1 || dates[i - 1] !== current.prev) return () => null;
    }
    return code => {
      const a = current.actual.get(code), b = previous.actual.get(code);
      if (compatible(a,b)) {
        // An explicitly confirmed zero denominator is never rescued by an
        // inconsistent estimate. Zero numerator is a real ratio of zero.
        if (b.volume === 0) return null;
        const value = a.volume / b.volume;
        return Number.isFinite(value) ? { value, reference:false, day, previousDay:current.prev,
          ...(a.providerId==='hithink-opening-v1'?{sourceLabel:'同花顺金融数据 API'}:{}) } : null;
      }
      const ar = current.reference.get(code), br = previous.reference.get(code);
      if (!compatible(ar,br) || br.volume <= 0 || b?.status === 'no-execution' || a?.status === 'no-execution') return null;
      const value = ar.volume / br.volume;
      return Number.isFinite(value) ? { value, reference:true, day, previousDay:current.prev } : null;
    };
  }
  function referenceBlockReason(code,day,dates=[],verified=false) {
    const current=days.get(day);
    // A confirmed zero on the preceding exchange day must win even when
    // there is no private file for today. With a verified calendar, never
    // choose the preceding date from a conflicting private file or a weekday.
    const index=verified&&Array.isArray(dates)?dates.indexOf(day):-1;
    const previousDay=index>=0?(index>0?dates[index-1]:null):current?.prev;
    if(days.get(previousDay)?.actual.get(code)?.status==='no-execution')return 'previous-zero';
    if(current?.actual.get(code)?.status==='no-execution')return 'current-zero';
    return null;
  }
  return { importFiles, lookupFor, referenceBlockReason,
    blocksReference:(code,day,dates,verified)=>!!referenceBlockReason(code,day,dates,verified),
    previousDay: day => days.get(day)?.prev || null,
    clear: () => days.clear() };
}

// For a permitted existing minute source, consider only the earliest actual
// 09:30 chart point. No request is made and no minute row is declared a trade.
// Permission and the provider's date/previous-trading-day must be established
// before the owner calls this adapter; arbitrary incoming quotes cannot enable it.
export function openingMinuteReference(data, context) {
  if (!context || context.privateAnalysisPermitted !== true ||
      !validDay(context.tradeDate) || !validDay(context.previousTradingDate) ||
      !isAuctionStock(data?.code) || !ID.test(context.providerId || '') || !ID.test(context.authorizationRef || '') ||
      !Array.isArray(data.items) || !['tencent-minute','tencent-5day','eastmoney-trends2',
        'aktools-stock_zh_a_hist_min_em'].includes(data.source)) return null;
  if (data.stale || data.upstreamStale || data.cacheSource === 'stale') return null;
  const first = data.items[0];
  if (!first || chartTimeToDate(first.time) !== context.tradeDate || chartSecondsToTime(first.time) !== '09:30' ||
      typeof first.volume !== 'number' || !Number.isFinite(first.volume) || first.volume <= 0) return null;
  if(data.source.startsWith('tencent-')&&!tencentAuctionVolumeUnit(data.code))return null;
  const series = data.source.startsWith('tencent-') ? 'tencent-minute-first-v1' : 'eastmoney-trends-first-v1';
  return {
    schemaVersion:1, kind:'opening-minute-reference-v1', privateUseOnly:true,
    tradeDate: context.tradeDate, previousTradingDate: context.previousTradingDate,
    records:[{ code:data.code, open:{status:'reference', volume:first.volume,
      unit:data.source.startsWith('tencent-')?tencentAuctionVolumeUnit(data.code):'lot', precision:'as-reported', series, slot:'09:30-first',
      providerId:context.providerId, authorizationRef:context.authorizationRef,
      capturedAt:context.capturedAt, privateAnalysisPermitted:true} }]
  };
}

// Existing, actually viewed Tencent charts only. Transient local arithmetic;
// no additional request, server transfer, raw data or saved historical archive.
export function createViewedTencentAuctionBook() {
  const viewed = new Map();
  function observe(data, day) {
    if (!validDay(day) || !isAuctionStock(data?.code) || !['tencent-minute','tencent-5day'].includes(data.source) ||
        data.stale || data.upstreamStale || data.cacheSource === 'stale') return false;
    const first = data.items?.[0];
    if (!first || chartTimeToDate(first.time) !== day || chartSecondsToTime(first.time) !== '09:30' ||
        typeof first.volume !== 'number' || !Number.isFinite(first.volume) || first.volume <= 0) return false;
    if (!viewed.has(day)) viewed.set(day,new Map());
    const rows = viewed.get(day);
    if (rows.get(data.code) === first.volume) return false;
    rows.set(data.code,first.volume);
    return true;
  }
  function lookupFor(day, dates, verified) {
    if (!verified || !Array.isArray(dates)) return () => null;
    const i = dates.indexOf(day);
    if (i < 1) return () => null;
    const previousDay = dates[i-1], a=viewed.get(day), b=viewed.get(previousDay);
    return code => {
      const today=a?.get(code), yesterday=b?.get(code);
      if (!(today>0 && yesterday>0)) return null;
      const ratio=today/yesterday;
      return Number.isFinite(ratio) ? {value:ratio, reference:true, day, previousDay} : null;
    };
  }
  function getReference(code,day) {
    const volume=viewed.get(day)?.get(code),unit=tencentAuctionVolumeUnit(code);
    return volume>0&&unit?{volume,unit}:null;
  }
  return {observe,lookupFor,getReference,has:(code,day) => viewed.get(day)?.has(code) === true,clear:() => viewed.clear()};
}

export function openingRatioDisplay(ratio) {
  if(ratio?.blockedReason==='previous-zero')return {text:'—',title:'上一交易日已确认开盘竞价无成交（0），量比无定义；不使用参考覆盖'};
  if(ratio?.blockedReason==='current-zero')return {text:'—',title:'当日已确认开盘竞价无成交（0），缺少同口径有效的昨日成交量'};
  if(ratio?.blockedReason==='conflicting-opening-snapshot')return {text:'—',title:'当日或上一交易日开盘成交快照互相矛盾；不从分钟参考补猜'};
  if(ratio?.blockedReason==='hithink-conflict')return {text:'—',title:'同花顺金融数据 API 开盘终态快照互相矛盾；不从参考补猜'};
  if(ratio?.phase?.startsWith('hithink-')) {
    const virtual=ratio.phase==='hithink-indicative',confirmed=ratio.phase==='hithink-confirmed';
    const value=Number.isFinite(ratio.value)?(virtual?'虚≈':confirmed?'':'≈')+ratio.value.toFixed(2):'—';
    const details=['来源：同花顺金融数据 API',virtual?'实时竞价匹配参考，非真实成交':confirmed?'经确认的最终开盘成交':'供应商终态，独立成交/单位未核实'];
    if(Number.isFinite(ratio.reportedVolume))details.push('供应商竞价量 '+ratio.reportedVolume+(ratio.volumeUnit?' '+ratio.volumeUnit:'（单位待核）'));
    if(Number.isFinite(ratio.providerVolumeRatio))details.push('供应商量比 '+ratio.providerVolumeRatio+'（分母未核）');
    details.push('本栏为同序列今日/上一真实交易日开盘量'+(confirmed?'':'参考')+'：'+ratio.day+' / '+(ratio.previousDay??'—'));
    return {text:value,title:details.join('；')};
  }
  if (!ratio || !Number.isFinite(ratio.value)) return {text:'—',title:'缺少两相邻交易日同口径开盘竞价量或昨日为零'};
  if(ratio.phase==='indicative'||ratio.phase==='preopen-snapshot') {
    const virtual=ratio.phase==='indicative';
    return {text:(virtual?'虚≈':'≈')+ratio.value.toFixed(2),
      title:(virtual?'盘前虚拟匹配量参考，非真实成交':'09:25后腾讯盘前成交快照参考')+
      '（源时间 '+ratio.sourceTime+'，分母 '+ratio.priorKind+'）：'+ratio.day+' / '+ratio.previousDay};
  }
  return {
    text:(ratio.reference?'≈':'') + ratio.value.toFixed(2),
    title:(ratio.reference?'首分钟开盘竞价参考量比（非精确成交）：':'已确认开盘竞价量比：') +
      ratio.day + ' / ' + ratio.previousDay +
      (ratio.sourceLabel==='同花顺金融数据 API'?'；来源：同花顺金融数据 API；按两相邻真实交易日开盘竞价成交量自行计算':'')
  };
}
