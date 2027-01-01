import { THS_SOURCE } from './client.js';
import { getBeijingDate } from '../../src/js/time.js';
import { isAuctionStock } from '../../src/js/services/auctionRatio.js';

const finite=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const positive=v=>finite(v)>0?v:null;
const nonnegative=v=>finite(v)!==null&&v>=0?v:null;
const text=v=>typeof v==='string'&&v.trim()?v:null;
const timestamp=v=>Number.isSafeInteger(v)&&v>0&&v<=8640000000000000?v:null;
const dayOf=v=>timestamp(v)===null?null:getBeijingDate(new Date(v));
const dateRE=/^\d{4}-\d{2}-\d{2}$/;
const validDay=v=>typeof v==='string'&&dateRE.test(v)&&dayOf(Date.parse(v+'T00:00:00+08:00'))===v;
const identity=v=>typeof v==='string'?v.trim().toUpperCase():null;
const tradingStart=(day,time)=>Date.parse(day+'T'+time+'+08:00');
const assert=(ok,message)=>{if(!ok)throw new Error('同花顺数据契约: '+message);};
const isRow=v=>v&&typeof v==='object'&&!Array.isArray(v);

function requireData(result,paths) {
  assert(result?.provider===THS_SOURCE&&paths.includes(result.endpoint)&&isRow(result.data)&&isRow(result.query),'数据来源或响应形态不符');
  return result.data;
}
function requested(result, {single='thscode',batch='thscodes'}={}) {
  return [...new Set(String(result.query[batch]??result.query[single]??'').split(',').map(identity).filter(Boolean))];
}
function identityRows(rows,codes,{allowUnrequested=false}={}) {
  assert(Array.isArray(rows),'记录不是数组');
  const map=new Map();
  for(const row of rows){
    const code=identity(row?.thscode);
    if(!code)continue; // explicitly unknown identifiers are not guessed.
    assert(allowUnrequested||codes.includes(code),'返回未请求代码');
    assert(!map.has(code),'重复代码');
    map.set(code,row);
  }
  return map;
}
function provenance(result,data) {
  return {provider:THS_SOURCE,endpoint:result.endpoint,requestId:result.requestId??null,receivedAt:timestamp(result.receivedAt),
    dataTimestamp:timestamp(data.timestamp)};
}
function stockCode(thscode) {
  const m=/^(\d{6})\.(SH|SZ|BJ)$/.exec(thscode??'');
  if(!m)return null;
  const code=m[2].toLowerCase()+m[1];
  return isAuctionStock(code)?code:null;
}
const pricePaths=['/api/a-share/prices/snapshot','/api/fund/market/snapshot','/api/a-share-index/prices/snapshot'];

// Snapshot timestamp is the group's newest timestamp; never stamp every
// constituent, invent status, or feed it directly into the voice/minute path.
export function normalizeHithinkPriceSnapshot(result,verifiedIdentities=[]) {
  const data=requireData(result,pricePaths),codes=requested(result);
  const map=identityRows(data.item,codes,{allowUnrequested:codes.length===0});
  const names=new Map(verifiedIdentities.map(r=>[identity(r.thscode),r]));
  const rows=[];
  for(const [thscode,row] of map){
    const meta=names.get(thscode);
    const domain=result.endpoint.split('/')[2];
    const wanted=domain==='a-share'?'a-share':domain==='a-share-index'?'a-share-index':null;
    if(!meta||wanted&&meta.asset_type!==wanted||!wanted&&!['fund-etf','fund-lof'].includes(meta.asset_type))continue;
    rows.push({thscode,code:meta.code??null,name:text(meta.name),assetType:meta.asset_type,
      price:positive(row.last_price),change:finite(row.price_change),changePercent:finite(row.price_change_ratio_pct),
      prevClose:positive(row.prev_price),open:positive(row.open_price),high:positive(row.high_price),low:positive(row.low_price),
      volume:nonnegative(row.volume),volumeUnit:wanted==='a-share'?'share':null,amount:nonnegative(row.turnover),
      currency:wanted==='a-share'?'CNY':text(meta.currency),turnoverRatio:finite(row.turnover_ratio_pct),
      upstreamTimestampCandidate:codes.length===1&&map.size===1?timestamp(data.timestamp):null,
      quoteDate:null,quoteTime:null,marketStatus:null,ordinaryVolumeRatio:null,voiceEligible:false});
  }
  return {...provenance(result,data),rows,missing:codes.filter(code=>!rows.some(r=>r.thscode===code)),
    universeComplete:false,perSymbolTimestampVerified:false};
}

const historyPaths=['/api/a-share/prices/historical','/api/a-share/prices/historical-batch',
  '/api/a-share-index/prices/historical','/api/a-share-index/prices/historical-batch',
  '/api/fund/market/historical','/api/fund/market/historical-batch','/api/futures/prices/daily','/api/options/prices/daily'];
export function normalizeHithinkHistory(result,{closedThrough,verifiedTradingDays}={}) {
  const data=requireData(result,historyPaths),codes=requested(result),batch=result.endpoint.endsWith('-batch');
  assert(codes.length>0,'缺少完整标的');
  const stock=result.endpoint.startsWith('/api/a-share/');
  const fund=result.endpoint.startsWith('/api/fund/');
  const derivative=/^\/api\/(futures|options)\//.test(result.endpoint);
  const interval=derivative?'1d':result.query.interval??'1d';
  const adjust=stock?result.query.adjust??'forward':fund?'forward':null;
  assert(['1d','1w','1mo'].includes(interval),'不支持周期');
  assert(interval==='1d'||stock&&batch,'非公开周期');
  if(batch){
    assert(data.interval===interval,'批量周期不符');
    assert(stock?data.adjust===adjust:(data.adjust===null||data.adjust===undefined),'批量复权口径不符');
  }
  if(derivative)assert(data.thscode===codes[0]&&['day_1','1d'].includes(data.interval),'衍生品代码或周期不符');
  const map=batch?identityRows(data.item,codes):new Map([[codes[0],data]]);
  const groups=[];
  const dates=Array.isArray(verifiedTradingDays)?new Set(verifiedTradingDays):null;
  const begin=dayOf(Number(result.query.start)),end=dayOf(Number(result.query.end));
  for(const thscode of codes){
    const group=map.get(thscode);
    if(!group){groups.push({thscode,status:'missing',items:[]});continue;}
    assert(Array.isArray(group.item),'历史数据组损坏');
    if(group.thscode!==undefined)assert(identity(group.thscode)===thscode,'历史组身份不符');
    let prev=null, invalid=0, future=0; const items=[];
    for(const r of group.item) {
      const rawTime=derivative?r.timestamp:r.date_ms,day=dayOf(rawTime);
      const open=positive(r.open_price),high=positive(r.high_price),low=positive(r.low_price),close=positive(r.close_price);
      assert(validDay(day)&&(!prev||day>prev),'历史日期重复、逆序或无效');
      prev=day;
      if(begin&&day<begin||end&&day>end)throw new Error('同花顺数据契约: K线超出请求日期');
      if(closedThrough&&day>closedThrough){future++;continue;}
      // Derivative trading-day labels may differ from civil date; do not
      // reuse A-share exchange calendars for them.
      if(dates&&interval==='1d'&&!derivative&&!dates.has(day)){invalid++;continue;}
      if([open,high,low,close].some(v=>v===null)||high<Math.max(open,close,low)||low>Math.min(open,close,high)){invalid++;continue;}
      items.push({date:day,time:day,sourceTime:rawTime,open,high,low,close,volume:nonnegative(r.volume),
        amount:nonnegative(r.turnover),volumeUnit:stock?'share':null,settlement:null,openInterest:null});
    }
    groups.push({thscode,status:invalid?'incomplete':items.length?'available':future?'not-closed':'empty',
      invalid,future,dataTimestamp:timestamp(group.timestamp),items});
  }
  return {...provenance(result,data),interval,adjust,closedThrough:closedThrough??null,groups,
    mixedSourcesAllowed:false,calendarVerified:!!dates};
}

export function normalizeHithinkCalendar(result,knownDates=[]) {
  const data=requireData(result,['/api/a-share/calendar/trading-days']);
  assert(Array.isArray(data.item),'交易日列表缺失');
  const dates=[];
  for(const row of data.item){
    const day=typeof row.date==='string'?row.date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3'):null;
    assert(validDay(day)&&dayOf(row.date_ms)===day&&(!dates.length||day>dates.at(-1)),'交易日时标或顺序不符');
    dates.push(day);
  }
  const known=new Set(knownDates),observed=new Set(dates);
  const overlap=knownDates.filter(d=>d>=dates[0]&&d<=dates.at(-1));
  return {...provenance(result,data),dates,coverageStart:dates[0]??null,coverageEnd:dates.at(-1)??null,
    missingKnown:overlap.filter(d=>!observed.has(d)),unmatched:knownDates.length?dates.filter(d=>d>=knownDates[0]&&d<=knownDates.at(-1)&&!known.has(d)):[],
    futureCoverage:false,replaceCalendar:false};
}

export function normalizeHithinkPool(result) {
  const paths=['limit-up-pool','limit-down-pool','limit-break-pool'].map(p=>'/api/a-share/special-data/'+p);
  const data=requireData(result,paths);
  const p=data.pagination,day=dayOf(Number(result.query.date_ms));
  assert(day&&isRow(p)&&Number.isSafeInteger(p.page)&&p.page>=1&&Number.isSafeInteger(p.total)&&p.total>=0&&Number.isSafeInteger(p.pages)&&p.pages>=0,'必须明确交易日与分页');
  assert(p.page===Number(result.query.page??1)&&p.size===Number(result.query.size??50),'分页回显不符');
  const rows=identityRows(data.item,[],{allowUnrequested:true});
  const items=[];
  for(const [thscode,r] of rows){
    const code=stockCode(thscode);if(!code)continue;
    const up=result.endpoint.endsWith('limit-up-pool'),down=result.endpoint.endsWith('limit-down-pool'),broken=result.endpoint.endsWith('limit-break-pool');
    items.push({code,thscode,name:text(r.name),price:positive(r.last_price),changePercent:finite(r.price_change_ratio_pct),
      kind:up?'limitUp':down?'limitDown':'broken',limitUpCount:up?nonnegative(r.continue_day_cnt):null,
      continueDayText:up?text(r.continue_day_text):null,limitUpTime:up?text(r.limit_up_time):null,
      limitUpReason:up?text(r.limit_up_reason):null,sealMoney:up?nonnegative(r.seal_money):null,maxSealMoney:up?nonnegative(r.max_seal_money):null,
      breakCount:broken?nonnegative(r.open_times):null,amount:broken?nonnegative(r.turnover):null,
      firstLimitTime:null,lastLimitTime:null,industry:null,limitStats:null,
      firstLimitDownTime:down?text(r.first_limit_time):null,lastLimitDownTime:down?text(r.last_limit_time):null,
      // This pool does not expose all existing watchboard metadata.
      raw:r});
  }
  return {...provenance(result,data),tradeDate:day,items,pagination:{...p},complete:p.page===1&&p.pages<=1&&items.length===p.total,replaceWholePool:false};
}

export function normalizeHithinkDragonTiger(result) {
  const data=requireData(result,['/api/a-share/special-data/dragon-tiger-list']);
  assert(validDay(data.trade_date)&&(!result.query.date||result.query.date===data.trade_date),'龙虎榜交易日不符');
  assert(Array.isArray(data.stock_items)&&Array.isArray(data.hot_money_items),'龙虎榜列表缺失');
  const pct=v=>finite(v)!==null?v*100:null;
  return {...provenance(result,data),tradeDate:data.trade_date,boardType:data.board_type,rows:data.stock_items.map(r=>({
    thscode:identity(r.thscode),ticker:text(r.ticker),name:text(r.name),rangeDays:nonnegative(r.range_days),
    changePercent:pct(r.change),netRatePercent:pct(r.net_rate),netAmount:finite(r.net_value),buyAmount:nonnegative(r.buy_value),
    sellAmount:nonnegative(r.sell_value),limitCause:text(r.limit_reason),listingReason:null,interpretation:null,raw:r
  })),hotMoney:data.hot_money_items};
}

export function normalizeHithinkAuctionObservation(result,{tradeDate,verifiedTradingDays}={}) {
  const data=requireData(result,['/api/a-share/auction/snapshot']);
  const codes=requested(result),requestedAt=timestamp(result.requestedAt),receivedAt=timestamp(result.receivedAt),assembledAt=timestamp(data.timestamp);
  const stage=result.query.stage??'final';
  assert(validDay(tradeDate)&&Array.isArray(verifiedTradingDays)&&verifiedTradingDays.includes(tradeDate),'未验证交易日');
  const start=tradingStart(tradeDate,stage==='live'?'09:15:00':'09:25:00');
  const cutoff=tradingStart(tradeDate,stage==='live'?'09:25:00':'09:30:00');
  assert(requestedAt!==null&&receivedAt!==null&&assembledAt!==null&&requestedAt>=start&&receivedAt>=requestedAt&&receivedAt<cutoff&&
    assembledAt>=requestedAt-1000&&assembledAt<=receivedAt+1000&&assembledAt>=start&&assembledAt<cutoff,'竞价请求、响应组装或收到时刻越界');
  assert(data.auction_phase===stage&&data.data_status==='ready','竞价未就绪或阶段不符');
  const rows=identityRows(data.item,codes),items=[];
  for(const [thscode,r] of rows){
    const code=stockCode(thscode);
    if(!code||positive(r.auction_price)===null||positive(r.auction_volume)===null||positive(r.auction_amount)===null)continue;
    items.push({code,thscode,stage,tradeDate,price:r.auction_price,volume:r.auction_volume,amount:r.auction_amount,
      unmatched:finite(r.auction_unmatched),providerVolumeRatio:nonnegative(r.auction_volume_ratio),
      providerYesterdayRatioPercent:finite(r.auction_yesterday_ratio_pct),
      volumeUnit:null,actualTradeDateVerified:false,actualTotalVerified:false,assembledAt,receivedAt,
      // Provider ratio denominator is unspecified; this is not the user's ratio.
      raw:r});
  }
  return {...provenance(result,data),tradeDate,stage,items,missing:codes.filter(code=>!items.some(r=>r.thscode===code)),
    isReferenceOnly:true};
}

// Explicit independent same-day/unit qualification; no use of vendor ratio,
// unconfirmed zero, snapshot assembly time as exchange time, or minute proxy.
export function qualifyHithinkOpening(row,evidence) {
  if(!row||row.stage!=='final'||evidence?.type!=='independent-final-opening-match'||evidence.tradeDate!==row.tradeDate||
    evidence.thscode!==row.thscode||!['share','lot'].includes(evidence.volumeUnit)||
    !Number.isSafeInteger(evidence.executedShares)||evidence.executedShares<=0||
    !(evidence.executedPrice>0)||row.price!==evidence.executedPrice||
    (evidence.volumeUnit==='share'?row.volume:row.volume*100)!==evidence.executedShares||
    Math.abs(row.amount-evidence.executedShares*evidence.executedPrice)>0.01)return null;
  return {...row,volumeUnit:evidence.volumeUnit,actualTradeDateVerified:true,actualTotalVerified:true,qualification:evidence.type};
}
export function computeHithinkOpeningRatio(today,previous,verifiedTradingDays) {
  if(!today?.actualTradeDateVerified||!today.actualTotalVerified||!previous?.actualTradeDateVerified||!previous.actualTotalVerified||
    today.thscode!==previous.thscode||today.volumeUnit!==previous.volumeUnit||!['share','lot'].includes(today.volumeUnit)||
    !Array.isArray(verifiedTradingDays))return null;
  const i=verifiedTradingDays.indexOf(today.tradeDate);
  if(i<1||verifiedTradingDays[i-1]!==previous.tradeDate||!finite(previous.volume)||previous.volume<=0||nonnegative(today.volume)===null)return null;
  const value=today.volume/previous.volume;return Number.isFinite(value)?{value,day:today.tradeDate,previousDay:previous.tradeDate,source:THS_SOURCE}:null;
}

// Keep contradictory final observations sticky. User's exact ratio can
// consume only qualified same-day records, not a vendor-supplied ratio field.
export function createHithinkOpeningBook() {
  const days=new Map();
  function observe(observation){
    assert(validDay(observation.tradeDate)&&['live','final'].includes(observation.stage)&&Array.isArray(observation.items),'invalid opening observation');
    let rows=days.get(observation.tradeDate);
    if(!rows){rows=new Map();days.set(observation.tradeDate,rows);if(days.size>8)days.delete([...days.keys()].sort()[0]);}
    for(const r of observation.items){
      if(r.tradeDate!==observation.tradeDate||r.stage!==observation.stage||!r.thscode)continue;
      const prev=rows.get(r.thscode);
      if(prev?.conflict)continue;
      if(prev?.stage==='final'){
        if(r.stage==='live')continue;
        if(prev.price!==r.price||prev.volume!==r.volume||prev.amount!==r.amount)rows.set(r.thscode,{tradeDate:r.tradeDate,thscode:r.thscode,conflict:true});
        else if(!prev.archiveReceivedAt&&r.receivedAt>=tradingStart(r.tradeDate,'09:26:00'))rows.set(r.thscode,{...prev,archiveReceivedAt:r.receivedAt});
        continue;
      }
      if(!prev||r.stage==='final'||r.assembledAt>prev.assembledAt)rows.set(r.thscode,{...r,archiveReceivedAt:r.stage==='final'&&r.receivedAt>=tradingStart(r.tradeDate,'09:26:00')?r.receivedAt:null});
    }
  }
  function qualify(day,thscode,evidence){
    const rows=days.get(day),r=rows?.get(thscode);
    if(!r||r.conflict)return false;
    const q=qualifyHithinkOpening(r,evidence);if(!q)return false;
    rows.set(thscode,q);return true;
  }
  return {observe,qualify,record:(day,thscode)=>structuredClone(days.get(day)?.get(thscode)??null),
    ratio:(day,thscode,dates)=>{
      const i=dates.indexOf(day);return i>0?computeHithinkOpeningRatio(days.get(day)?.get(thscode),days.get(dates[i-1])?.get(thscode),dates):null;
    }};
}

// Bridge to the existing monitor's private day-file import. This does not
// assert real qualification from a file/synthetic observation alone. Operator
// must have documented private-analysis permission and independent evidence.
export function exportQualifiedHithinkArchive({tradeDate,verifiedTradingDays,records,authorizationRef}={}) {
  assert(validDay(tradeDate)&&Array.isArray(verifiedTradingDays)&&Array.isArray(records)&&
    typeof authorizationRef==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(authorizationRef),'私人档来源授权或交易日未确认');
  const i=verifiedTradingDays.indexOf(tradeDate);
  assert(i>0,'缺少已验证前一交易日');
  const out=[],seen=new Set();
  for(const r of records){
    const archiveAt=r.archiveReceivedAt??r.receivedAt;
    assert(r.actualTradeDateVerified&&r.actualTotalVerified&&r.qualification==='independent-final-opening-match'&&r.tradeDate===tradeDate&&r.stage==='final'&&
      r.code===stockCode(r.thscode)&&r.code&&!seen.has(r.code)&&['share','lot'].includes(r.volumeUnit)&&positive(r.volume)!==null&&
      archiveAt>=tradingStart(tradeDate,'09:26:00')&&archiveAt<tradingStart(tradeDate,'09:30:00'),'仅真实资格记录可归档；原私人档保守09:26门槛保持');
    seen.add(r.code);
    out.push({code:r.code,open:{status:'reported',volume:r.volume,unit:r.volumeUnit,time:null,precision:'as-reported',
      providerId:'hithink-opening-v1',authorizationRef,privateAnalysisPermitted:true,capturedAt:new Date(archiveAt).toISOString()},close:{status:'missing'}});
  }
  return {schemaVersion:1,kind:'final-auction-archive-v1',privateUseOnly:true,tradeDate,previousTradingDate:verifiedTradingDays[i-1],records:out};
}

export function normalizeHithinkMetadata(result) {
  const data=requireData(result,['/api/meta/tickers/search','/api/meta/tickers/list']);
  const map=identityRows(data.item,[],{allowUnrequested:true});
  return {...provenance(result,data),items:[...map.entries()].map(([thscode,r])=>({
    thscode,ticker:text(r.ticker),name:text(r.name),exchange:text(r.exchange),asset_type:text(r.asset_type),currency:text(r.currency),
    // Only A-share metadata plus explicit exchange prefix can establish an
    // existing stock identity; do not map index/ETF or futures main contracts
    // by six-digit similarity.
    code:r.asset_type==='a-share'?stockCode(thscode):null,
    listDate:validDay(r.list_date)?r.list_date:null,endDate:validDay(r.end_date)?r.end_date:null,
    lastTradeDate:validDay(r.last_trade_date)?r.last_trade_date:null,lastDeliveryDate:validDay(r.last_delivery_date)?r.last_delivery_date:null
  })),universeComplete:false};
}

export function normalizeHithinkDerivativeIntraday(result,{expectedTradeDate}={}) {
  const data=requireData(result,['/api/futures/prices/intraday','/api/options/prices/intraday']);
  assert(identity(data.thscode)===identity(result.query.thscode)&&validDay(data.date)&&
    (!expectedTradeDate||data.date===expectedTradeDate)&&data.session===(result.query.session??'intraday')&&Array.isArray(data.item),'期货/期权交易日、标的或阶段不符');
  assert(result.query.trade_date===undefined||String(result.query.trade_date)==='0','历史分时端内专用');
  let previous=0;const items=[];
  for(const row of data.item){
    const at=timestamp(row.timestamp);
    assert(at&&at>previous,'分时点顺序或时间戳无效');previous=at;
    items.push({timestamp:at,tradeDate:data.date,price:positive(row.price),volume:nonnegative(row.volume),amount:nonnegative(row.turnover),
      volumeUnit:null,volumeSemantics:null,open:null,high:null,low:null,prevSettlement:null,openInterest:null,avgPrice:null});
  }
  return {...provenance(result,data),thscode:identity(data.thscode),tradeDate:data.date,session:data.session,items,
    currentDayOnly:true,voiceEligible:false,replaceHistoricalIntraday:false};
}

export function normalizeHithinkDerivativeSchedule(result) {
  const data=requireData(result,['/api/futures/calendar/trading-schedule','/api/futures/calendar/session-timeline','/api/options/calendar/session-timeline']);
  assert(identity(data.thscode)===identity(result.query.thscode)&&typeof data.timezone==='string'&&data.timezone,'期货/期权日程身份或时区不符');
  if(result.endpoint.endsWith('/trading-schedule')){
    assert(Array.isArray(data.trade_dates)&&Array.isArray(data.regular_schedules)&&Array.isArray(data.special_schedules)&&Array.isArray(data.daylight_saving_periods),'期货日程结构不完整');
    assert(data.trade_dates.every((v,i)=>validDay(v)&&(!i||v>data.trade_dates[i-1])),'交易日序列无效');
  }else{
    assert(validDay(data.trade_date)&&Array.isArray(data.trade_stages)&&Array.isArray(data.exchange_sessions),'交易阶段结构不完整');
    for(const s of [...data.trade_stages.map(r=>r.trade_ranges),...data.exchange_sessions.map(r=>r.phase_range)]){
      assert(Array.isArray(s)&&s.every(r=>timestamp(r.begin_time)&&timestamp(r.end_time)&&r.begin_time<r.end_time),'交易时间范围无效');
    }
  }
  return {...provenance(result,data),thscode:identity(data.thscode),timezone:data.timezone,raw:data,
    replacementEligible:false,reason:'需逐品种夜盘归属、特殊日、夏令时与既有交易所规则实证；不把响应时刻或自然日当交易日'};
}

// Migration test only: prefer the *entire* new closed series only after
// exact identity, window, adjustment, explicit volume unit and price/volume
// tolerances are independently agreed. Never splice two differently adjusted
// histories or invent today's bar from a batched quote timestamp.
export function evaluateHithinkDailyReplacement(normalized,{thscode,legacy,requiredDates,legacyVolumeUnit,priceTolerance,volumeShareTolerance}={}) {
  const fail=reason=>({eligible:false,reason,items:null});
  if(!normalized||normalized.provider!==THS_SOURCE||normalized.interval!=='1d'||!normalized.calendarVerified||
    !normalized.closedThrough||!legacy||legacy.thscode!==thscode||legacy.adjust!==normalized.adjust||
    !Array.isArray(legacy.items)||!Array.isArray(requiredDates)||!requiredDates.length||
    !['share','lot'].includes(legacyVolumeUnit)||typeof priceTolerance!=='number'||!Number.isFinite(priceTolerance)||priceTolerance<0||
    typeof volumeShareTolerance!=='number'||!Number.isFinite(volumeShareTolerance)||volumeShareTolerance<0)return fail('unverified migration context');
  const group=normalized.groups.find(g=>g.thscode===thscode);
  if(group?.status!=='available'||group.invalid||group.items.length!==requiredDates.length||
    legacy.items.length!==requiredDates.length||new Set(requiredDates).size!==requiredDates.length||
    !requiredDates.every((d,i)=>validDay(d)&&d<=normalized.closedThrough&&(!i||d>requiredDates[i-1])))return fail('incomplete or incompatible closed series');
  for(let i=0;i<requiredDates.length;i++){
    const a=group.items[i],b=legacy.items[i];
    if(a.date!==requiredDates[i]||b.date!==requiredDates[i]||a.volumeUnit!=='share'||nonnegative(a.volume)===null||nonnegative(b.volume)===null)return fail('identity/date/volume unit not comparable');
    if(['open','high','low','close'].some(k=>positive(b[k])===null||Math.abs(a[k]-b[k])>priceTolerance)||
      Math.abs(a.volume-b.volume*(legacyVolumeUnit==='lot'?100:1))>volumeShareTolerance)return fail('price or volume non-equivalence');
  }
  return {eligible:true,reason:'same closed series verified within explicit tolerances',source:THS_SOURCE,
    items:group.items.map(r=>({...r,volume:legacyVolumeUnit==='lot'?r.volume/100:r.volume,volumeUnit:legacyVolumeUnit})),
    coverage:requiredDates,adjust:normalized.adjust,appendLiveQuote:false};
}
