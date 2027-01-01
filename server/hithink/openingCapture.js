import { normalizeHithinkAuctionObservation, createHithinkOpeningBook, exportQualifiedHithinkArchive } from './adapters.js';
import { THS_SOURCE, HithinkError, prepareHithinkRequest } from './client.js';

export async function captureHithinkOpening(client, config, {
  now=Date.now, sleep=ms=>new Promise(r=>setTimeout(r,ms)), onObservation=null
}={}) {
  const {tradeDate,verifiedTradingDays,thscodes,pollMs,maxRequests}=config??{};
  if(typeof tradeDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)||!Array.isArray(verifiedTradingDays)||
     !verifiedTradingDays.includes(tradeDate)||!Array.isArray(thscodes)||!thscodes.length||thscodes.length>100||
     new Set(thscodes).size!==thscodes.length||!Number.isSafeInteger(pollMs)||pollMs<1000||
     !Number.isSafeInteger(maxRequests)||maxRequests<1||maxRequests>900)throw new Error('Explicit verified trade day, at most 100 selected codes, cadence and budget required');
  const start=Date.parse(tradeDate+'T09:15:00+08:00'),match=Date.parse(tradeDate+'T09:25:00+08:00'),cutoff=Date.parse(tradeDate+'T09:30:00+08:00');
  if(now()<start-60000||now()>=cutoff)throw new Error('Run only within one minute before or during the verified opening window.');
  const codes=thscodes.join(',');
  prepareHithinkRequest('/api/a-share/auction/snapshot',{thscodes:codes,stage:'live'});
  const captures=[],observations=[],rejections=[];
  let attempts=0,stopReason='window-ended';
  if(now()<start)await sleep(start-now());
  while(now()<cutoff&&attempts<maxRequests){
    const tick=now(),stage=tick<match?'live':'final';attempts++;
    try{
      const result=await client.query('/api/a-share/auction/snapshot',{thscodes:codes,stage});
      // Preserve raw current-window response with provenance for independently
      // qualified research. Never call a cache reference a transaction.
      captures.push(result);
      let obs;
      try{obs=normalizeHithinkAuctionObservation(result,{tradeDate,verifiedTradingDays});}
      catch{rejections.push({stage,at:now(),reason:'unqualified-phase-time-or-identity'});}
      if(obs){
        observations.push(obs);
        // Private verified consumers may act immediately, before 09:30.
        // A failing consumer stops the session instead of hiding the error.
        if(onObservation)try{await onObservation(structuredClone(obs));}
        catch{stopReason='private consumer failed';break;}
      }
    }catch(e){
      const reason=e instanceof HithinkError?e.kind:'request failed';
      rejections.push({stage,at:now(),reason,code:e instanceof HithinkError?e.code:null,requestId:e instanceof HithinkError?e.requestId:null});
      // 3002 is a documented not-ready result; one later ordinary scheduled
      // observation is natural, not a tight reattempt. Refusal/rate/network
      // errors stop the entire bounded capture, no alternate route.
      if(!(e instanceof HithinkError&&e.code===3002)){stopReason=reason;break;}
    }
    const next=Math.min(tick+pollMs,stage==='live'?match:cutoff);
    if(now()<next)await sleep(next-now());
  }
  if(attempts>=maxRequests&&now()<cutoff&&stopReason==='window-ended')stopReason='configured-budget-ended';
  return {kind:'hithink-opening-observations-v1',provider:THS_SOURCE,tradeDate,verifiedTradingDays:[...verifiedTradingDays],
    attempts,stopReason,captures,observations,rejections,actualTotalsConfirmed:false};
}

export function archiveQualifiedCapture({capture,evidence,authorizationRef}) {
  if(capture?.kind!=='hithink-opening-observations-v1'||capture.provider!==THS_SOURCE||!Array.isArray(capture.captures)||!Array.isArray(evidence))throw new Error('Expected a private captured session and independent source evidence');
  const book=createHithinkOpeningBook(),context={tradeDate:capture.tradeDate,verifiedTradingDays:capture.verifiedTradingDays};
  // Recompute qualification from raw authorized captures; do not trust the
  // saved convenience observations array or precomputed ratio.
  for(const result of capture.captures){
    let obs;try{obs=normalizeHithinkAuctionObservation(result,context);}catch{continue;}
    book.observe(obs);
  }
  const records=[];
  for(const item of evidence){
    if(!book.qualify(capture.tradeDate,item.thscode,item))throw new Error('Opening sample missing, contradictory or not independently qualified');
    records.push(book.record(capture.tradeDate,item.thscode));
  }
  if(!records.length)throw new Error('No independently qualified opening records');
  return exportQualifiedHithinkArchive({...context,records,authorizationRef});
}
