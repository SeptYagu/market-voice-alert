import { THS_SOURCE } from './client.js';
import { normalizeHithinkHistory } from './adapters.js';

const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const day=/^\d{4}-\d{2}-\d{2}$/;
const validDay=v=>typeof v==='string'&&day.test(v)&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const assert=(ok,message)=>{if(!ok)throw new Error(message);};

// A deliberately simple signal interface: callback receives only the
// completed history (immutable copies), not the next session/open or any
// later data. Configured built-in strategies are data, never eval'd code.
export function strategyFromRules(config) {
  if(config?.type==='sma-cross'){
    const {short,long}=config;
    assert(Number.isSafeInteger(short)&&Number.isSafeInteger(long)&&short>=1&&long>short&&long<=500,'Invalid SMA periods');
    return completed=>{
      if(completed.length<long)return false;
      const avg=n=>completed.slice(-n).reduce((s,r)=>s+r.close,0)/n;
      return avg(short)>avg(long);
    };
  }
  if(config?.type==='trailing-return'){
    const {lookback,thresholdPct}=config;
    assert(Number.isSafeInteger(lookback)&&lookback>=1&&lookback<=500&&typeof thresholdPct==='number'&&Number.isFinite(thresholdPct),'Invalid research rule');
    return completed=>completed.length>lookback&&(completed.at(-1).close/completed.at(-lookback-1).close-1)*100>=thresholdPct;
  }
  throw new Error('Unsupported declarative research rule');
}

export function runDailyResearch({
  history, corporateActions, thscode, verifiedTradingDays, closedThrough, initialCapital, feeBps,
  rules, signal:customSignal
}={}) {
  assert(typeof thscode==='string'&&validDay(closedThrough)&&Array.isArray(verifiedTradingDays)&&verifiedTradingDays.length>1&&
    verifiedTradingDays.every((d,i)=>validDay(d)&&(!i||d>verifiedTradingDays[i-1])),'Explicit verified trading calendar and historical cutoff required');
  assert(positive(initialCapital)&&typeof feeBps==='number'&&Number.isFinite(feeBps)&&feeBps>=0&&feeBps<10000,'Explicit capital and hypothetical fees required');
  const normalized=normalizeHithinkHistory(history,{closedThrough,verifiedTradingDays});
  // No future-adjusted prices or silent dividend/split omissions. This
  // initial research engine rejects a corporate-action window; later add
  // point-in-time cash/holdings accounting instead of fabricating returns.
  assert(normalized.interval==='1d'&&normalized.adjust==='none'&&history.endpoint.startsWith('/api/a-share/prices/historical'),'Unadjusted A-share daily bars required');
  const group=normalized.groups.find(g=>g.thscode===thscode);
  assert(group?.status==='available'&&group.items.length>=2&&group.invalid===0,'Complete usable daily group required');
  const bars=group.items;
  const beijingDay=ms=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
  assert(Number.isSafeInteger(Number(history.query?.start))&&Number.isSafeInteger(Number(history.query?.end))&&
    beijingDay(Number(history.query.end))>=closedThrough,'Explicit history request coverage required');
  const startDay=beijingDay(Number(history.query.start));
  const expected=verifiedTradingDays.filter(d=>d>=startDay&&d<=closedThrough);
  assert(expected.length===bars.length&&expected.every((d,i)=>d===bars[i].date)&&bars.at(-1).date===closedThrough,'Daily coverage incomplete; no guessed missing/suspended sessions');
  assert(corporateActions?.provider===THS_SOURCE&&corporateActions.endpoint==='/api/a-share/corporate-actions/adjustment-factors'&&
    corporateActions.query?.thscode===thscode&&corporateActions.data?.thscode===thscode&&Array.isArray(corporateActions.data?.item),'Explicit same-security corporate actions required');
  const actionRows=corporateActions.data.item;
  const dates=actionRows.map(r=>{
    const ms=r.ex_date_ms;assert(Number.isSafeInteger(ms)&&ms>0,'Invalid corporate-action date');
    return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
  });
  assert(!dates.some(d=>d>=bars[0].date&&d<=closedThrough),'Corporate-action date in window: point-in-time accounting required');
  const {from,to}=corporateActions.query;
  assert((from===undefined||validDay(from)&&from<=bars[0].date)&&(to===undefined||validDay(to)&&to>=closedThrough),'Corporate-action query does not cover backtest');
  const strategy=customSignal??strategyFromRules(rules);
  assert(typeof strategy==='function','Signal must be a local function or supported rule');
  const fee=feeBps/10000;
  let cash=initialCapital,units=0,pending=false,peak=initialCapital,drawdown=0;
  const fills=[],equity=[],completed=[];
  for(let i=0;i<bars.length;i++){
    const b=bars[i];
    // Only prior-day signal may execute at today's observed open. Fractional
    // research exposure, no assertion that limit-locked orders would fill.
    if(i>0&&positive(b.volume)&&b.high!==b.low){
      if(pending&&units===0&&cash>0){
        units=cash/(b.open*(1+fee));const cost=units*b.open;const commission=cost*fee;cash=0;
        fills.push({date:b.date,side:'buy',signalDate:bars[i-1].date,price:b.open,units,fee:commission});
      }else if(!pending&&units>0){
        const proceeds=units*b.open,commission=proceeds*fee;cash+=proceeds-commission;
        fills.push({date:b.date,side:'sell',signalDate:bars[i-1].date,price:b.open,units,fee:commission});units=0;
      }
    }
    const value=cash+units*b.close;
    peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);equity.push({date:b.date,value});
    completed.push(Object.freeze({...b}));
    const decision=strategy(Object.freeze([...completed]));
    assert(typeof decision==='boolean','Signal must return a boolean after each completed session');
    pending=decision;
  }
  return {kind:'hypothetical-private-daily-research',provider:THS_SOURCE,thscode,from:bars[0].date,through:closedThrough,
    method:'previous completed close signal; next observed open; fractional exposure; no orders',rules:rules??'local callback',
    initialCapital,feeBps,finalValue:equity.at(-1).value,totalReturnPct:(equity.at(-1).value/initialCapital-1)*100,
    maxDrawdownPct:drawdown*100,tradeCount:fills.length,finalHoldings:units,fills,equity,
    limitations:['No corporate-action dates admitted','No actual execution/slippage or tax simulation','No survivorship-free universe inference','No data beyond supplied cutoff']};
}
