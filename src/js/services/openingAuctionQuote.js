// Isolated candidate: derive phase-specific observations from the existing
// Tencent quote response already delivered to the browser. No new upstream
// endpoint, raw observation export, account access, or durable storage.
// Real pre-open delivery/timing and provider field semantics REQUIRE market-day
// verification before this candidate may be deployed.
import { isAuctionStock, tencentAuctionVolumeUnit } from './auctionRatio.js';
import { getBeijingDate } from '../time.js';

// Work in integer shares and RMB cents. The reporting quantum is the
// precision actually supplied by the amount string, never a guessed lot.
function scaledInteger(raw,digits) {
  if(typeof raw!=='string')return null;
  const m=/^(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if(!m)return null;
  const fraction=m[2]||'';
  if(/[1-9]/.test(fraction.slice(digits)))return null;
  const factor=10**digits;
  const value=Number(m[1])*factor+Number(fraction.slice(0,digits).padEnd(digits,'0')||'0');
  if(!Number.isSafeInteger(value))return null;
  return {value,quantum:10**Math.max(0,digits-fraction.length)};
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
    const bp=scaledInteger(fields[9],2),bq=scaledInteger(fields[10],2),ap=scaledInteger(fields[19],2),aq=scaledInteger(fields[20],2);
    if (!(bp?.value>0)||bp.value!==ap?.value||!(bq?.value>0)||bq.value!==aq?.value)return null;
    return {...when,phase:'indicative',volume:bq.value/100,unit,priceCents:bp.value};
  }
  // In this session gap the only regular-session executions are the opening
  // match. Do not use a quote after 09:30, a blank defaulted to zero, or a
  // pre-open bid/ask. Cross-check the redundant raw volume/price/amount fields.
  const digits=unit==='share'?0:2;
  const price=scaledInteger(fields[3],2),open=scaledInteger(fields[5],2),shares=scaledInteger(fields[6],digits);
  const compound=String(fields[35]||'').split('/');
  if(compound.length!==3)return null;
  const compoundPrice=scaledInteger(compound[0],2),compoundShares=scaledInteger(compound[1],digits);
  const amount=scaledInteger(compound[2],2),repeated=scaledInteger(fields[36],digits);
  if (!(open?.value>0)||open.value!==price?.value||open.value!==compoundPrice?.value||
      !(shares?.value>0)||shares.value!==compoundShares?.value||shares.value!==repeated?.value||!(amount?.value>0))return null;
  // The one-price match must conserve gross turnover. Permit at most one
  // last-reported RMB amount quantum (1 yuan for whole-yuan strings, 1 cent
  // for cent strings) AND no more than 1% of expected turnover. Do not
  // infer extra shares, a different lot size, or a large percentage error.
  const expected=shares.value*open.value;
  if(!Number.isSafeInteger(expected))return null;
  const diff=Math.abs(amount.value-expected);
  if(diff>amount.quantum||diff>expected/100)return null;
  return {...when,phase:'final-window',volume:shares.value/(10**digits),unit,priceCents:open.value};
}

export function createOpeningAuctionQuoteBook() {
  const days=new Map();
  function observe(quote, now, dates, verified) {
    const v=quote?.openingAuction;
    if (!verified || !Array.isArray(dates) || !v || quote?.stale || quote?.source!=='tencent' ||
        !isAuctionStock(quote.code) || !dates.includes(v.day)||v.day!==getBeijingDate(now)||
        !Number.isFinite(v.at) || v.at>now.getTime()+2000 ||
        !Number.isFinite(v.volume)||v.volume<=0||v.unit!==tencentAuctionVolumeUnit(quote.code)||
        !Number.isSafeInteger(v.priceCents)||v.priceCents<=0) return false;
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
    if(old?.phase==='conflict')return false;
    if(old?.phase==='final-window') {
      if(indicative)return false;
      // A single opening match cannot have two different self-consistent
      // totals. No documented correction signal exists here. Do not choose
      // first/last or heal a conflict with another unverified quote; retain
      // the conflict even if the contradictory reply arrived out of order.
      if(old.volume!==v.volume||old.unit!==v.unit||old.priceCents!==v.priceCents){
        rows.set(quote.code,{phase:'conflict'});
        return true;
      }
      return false; // Equal repeat preserves the earliest captured evidence.
    }
    if(old && old.at>=v.at)return false;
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
      if(!a||a.phase==='conflict'||p?.phase==='conflict')return null;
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
  function blocksReference(code,day,dates,verified){
    if(!verified||!Array.isArray(dates))return false;
    const i=dates.indexOf(day);
    return i>=0&&(days.get(day)?.get(code)?.phase==='conflict'||
      i>0&&days.get(dates[i-1])?.get(code)?.phase==='conflict');
  }
  return {observe,lookupFor,blocksReference,hasFinal:(code,day)=>days.get(day)?.get(code)?.phase==='final-window',clear:()=>days.clear()};
}
