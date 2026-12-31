// Isolated candidate: derive phase-specific observations from the existing
// Tencent quote response already delivered to the browser. No new upstream
// endpoint, raw observation export, account access, or durable storage.
// Real pre-open delivery/timing and provider field semantics REQUIRE market-day
// verification before this candidate may be deployed.
import { isAuctionStock, tencentAuctionVolumeUnit } from './auctionRatio.js';
import { getBeijingDate } from '../time.js';

function number(raw) {
  if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw.trim())) return null;
  const n=Number(raw);
  return Number.isFinite(n) && n>=0 ? n : null;
}
function timeParts(raw) {
  if (typeof raw !== 'string' || !/^\d{14}$/.test(raw)) return null;
  const day=raw.slice(0,4)+'-'+raw.slice(4,6)+'-'+raw.slice(6,8);
  const clock=raw.slice(8,10)+':'+raw.slice(10,12)+':'+raw.slice(12,14);
  const at=Date.parse(day+'T'+clock+'+08:00');
  if (!Number.isFinite(at) || new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(clock)) return null;
  return {day,clock,at};
}
const samePrice=(a,b)=>a>0&&b>0&&Math.abs(a-b)<1e-8;

// The SSE Level-1 auction specification defines equal bid/ask first prices and
// quantities as indicative matching, not trades. Tencent's transport mapping
// during that phase remains a live acceptance prerequisite. In particular,
// STAR/BSE orderbook quantity units/phase cannot be inferred from a closed quote.
export function parseTencentOpeningAuctionObservation(code, fields) {
  if (!isAuctionStock(code) || !Array.isArray(fields) || fields[2]!==code.slice(2)) return null;
  const when=timeParts(fields[30]),unit=tencentAuctionVolumeUnit(code);
  if (!when || !unit || when.clock<'09:15:00' || when.clock>='09:30:00') return null;
  if (when.clock<'09:25:00') {
    if (unit!=='lot' || code.startsWith('bj')) return null;
    const bp=number(fields[9]),bq=number(fields[10]),ap=number(fields[19]),aq=number(fields[20]);
    if (!samePrice(bp,ap) || !(bq>0) || bq!==aq) return null;
    return {...when,phase:'indicative',volume:bq,unit};
  }
  // In this session gap the only regular-session executions are the opening
  // match. Do not use a quote after 09:30, a blank defaulted to zero, or a
  // pre-open bid/ask. Cross-check the redundant raw volume/price/amount fields.
  const price=number(fields[3]),open=number(fields[5]),volume=number(fields[6]);
  const compound=String(fields[35]||'').split('/');
  const compoundPrice=number(compound[0]),compoundVolume=number(compound[1]),amount=number(compound[2]),repeated=number(fields[36]);
  const shares=volume*(unit==='share'?1:100);
  if (!samePrice(price,open)||!samePrice(price,compoundPrice)||!(volume>0)||!Number.isSafeInteger(Math.round(shares))||Math.abs(shares-Math.round(shares))>1e-7||
      volume!==compoundVolume||volume!==repeated||!(amount>0)) return null;
  // The opening match has one price. Require a consistent gross turnover
  // and reject unit changes/previous-day or mixed-session cumulative totals.
  const factor=unit==='share'?1:100;
  const expected=volume*factor*open;
  const roundingAllowance=unit==='share'?open:open*99;
  if (Math.abs(amount-expected)>Math.max(roundingAllowance,expected*.01)) return null;
  return {...when,phase:'final-window',volume,unit};
}

export function createOpeningAuctionQuoteBook() {
  const days=new Map();
  function observe(quote, now, dates, verified) {
    const v=quote?.openingAuction;
    if (!verified || !Array.isArray(dates) || !v || quote?.stale || quote?.source!=='tencent' ||
        !isAuctionStock(quote.code) || !dates.includes(v.day)||v.day!==getBeijingDate(now)||
        !Number.isFinite(v.at) || v.at>now.getTime()+2000 ||
        !Number.isFinite(v.volume)||v.volume<=0||v.unit!==tencentAuctionVolumeUnit(quote.code)) return false;
    const open=Date.parse(v.day+'T09:15:00+08:00'),match=Date.parse(v.day+'T09:25:00+08:00'),cutoff=Date.parse(v.day+'T09:30:00+08:00');
    const received=now.getTime();
    const indicative=v.phase==='indicative';
    if (indicative ? !(v.at>=open&&v.at<match&&received>=open&&received<match&&received-v.at<=65000)
      : !(v.phase==='final-window'&&v.at>=match&&v.at<cutoff&&received>=match&&received<cutoff)) return false;
    if (!days.has(v.day)) {
      days.set(v.day,new Map());
      // Only transient recent data, no ever-growing archive.
      if(days.size>8)days.delete([...days.keys()].sort()[0]);
    }
    const rows=days.get(v.day),old=rows.get(quote.code);
    if (old && (old.phase==='final-window'&&indicative || old.at>=v.at)) return false;
    rows.set(quote.code,{...v});
    return true;
  }
  function lookupFor(day,dates,verified,viewed,now=new Date()) {
    if (!verified||!Array.isArray(dates)) return ()=>null;
    const i=dates.indexOf(day);
    if(i<1)return ()=>null;
    const previousDay=dates[i-1],current=days.get(day),previous=days.get(previousDay);
    return code=>{
      const a=current?.get(code),p=previous?.get(code);
      if(!a)return null;
      const indicative=a.phase==='indicative';
      if(indicative && (day!==getBeijingDate(now)||now.getTime()>=Date.parse(day+'T09:25:00+08:00')||
          now.getTime()-a.at>65000))return null;
      const b=p?.phase==='final-window'?p:viewed?.getReference(code,previousDay);
      if(!b||b.unit!==a.unit||!(b.volume>0))return null;
      const value=a.volume/b.volume;
      return Number.isFinite(value)?{value,reference:true,day,previousDay,phase:indicative?'indicative':'preopen-snapshot',
        sourceTime:a.clock,priorKind:p?.phase==='final-window'?'前一交易日盘前快照':'前一交易日腾讯首分钟参考'}:null;
    };
  }
  return {observe,lookupFor,hasFinal:(code,day)=>days.get(day)?.get(code)?.phase==='final-window',clear:()=>days.clear()};
}
