import { createHithinkClient, HithinkError, THS_SOURCE, listHithinkContracts, prepareHithinkRequest } from './client.js';
import { createHithinkOpeningBook, normalizeHithinkAuctionObservation } from './adapters.js';
import { isAuctionStock } from '../../src/js/services/auctionRatio.js';
import { createHithinkOpeningStore } from './openingStore.js';
import { getBeijingDate } from '../../src/js/time.js';

const PREFIX='/api/hithink/';
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&getBeijingDate(new Date(v+'T00:00:00+08:00'))===v;
const stamp=(day,clock)=>Date.parse(day+'T'+clock+'+08:00');
const currentDay=ms=>getBeijingDate(new Date(ms));
const safeIssue=e=>e instanceof HithinkError?{kind:e.kind,status:e.status,code:e.code,requestId:e.requestId}:{kind:'provider operation failed'};
function respond(res,status,data,headers={}) {
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store, max-age=0','vary':'Origin',
    'x-content-type-options':'nosniff','referrer-policy':'no-referrer',...headers});
  res.end(JSON.stringify(data));
}
async function readBody(req,max=16384){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw new Error('JSON required');
  const length=Number(req.headers['content-length']);
  if(Number.isFinite(length)&&length>max)throw new Error('body too large');
  let size=0;const chunks=[];
  for await(const chunk of req){
    size+=chunk.length;
    if(size>max)throw new Error('body too large');
    chunks.push(chunk);
  }
  const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('JSON object required');
  return parsed;
}
function ttlFor(endpoint){
  // Deduplicate concurrent tabs and coalesce repeated renders without slowing
  // the user's existing quote polling cadence or guessing provider limits.
  if(endpoint.endsWith('/snapshot')||endpoint.endsWith('/prices/intraday'))return 1000;
  if(endpoint.includes('/historical')||endpoint.includes('/calendar/')||endpoint.includes('/contracts/')||endpoint.includes('/meta/'))return 300000;
  return 60000;
}
function sameSiteRequest(req){
  if(req.headers['sec-fetch-site']==='cross-site')return false;
  if(!req.headers.origin)return true;
  try {return new URL(req.headers.origin).host.toLowerCase()===String(req.headers.host??'').toLowerCase();}catch{return false;}
}
function sameScale(a,b){
  const x=a?.amount/a?.price/a?.volume,y=b?.amount/b?.price/b?.volume;
  // This is consistency of the provider's raw series, not an inferred unit
  // or verified exchange execution. Keep the resulting ratio a reference.
  return Number.isFinite(x)&&x>0&&Number.isFinite(y)&&y>0&&Math.abs(x-y)<=Math.max(x,y)*0.001;
}
function referenceRow(book,day,previousDay,thscode){
  const current=book.record(day,thscode),prev=previousDay?book.record(previousDay,thscode):null;
  if(current?.conflict||prev?.conflict)return {code:thscode.split('.')[1].toLowerCase()+thscode.split('.')[0],blockedReason:'hithink-conflict'};
  if(!current)return null;
  const raw=current.raw??{};
  const exact=previousDay?book.ratio(day,thscode,[previousDay,day]):null;
  const consistent=prev?.stage==='final'&&prev.volume>0&&sameScale(current,prev);
  const ratio=exact?.value??(consistent?current.volume/prev.volume:null);
  return {code:current.code,day,previousDay,phase:current.stage==='live'?'hithink-indicative':exact?'hithink-confirmed':'hithink-final-reference',
    value:Number.isFinite(ratio)?ratio:null,reportedVolume:current.volume,reportedAmount:current.amount,reportedPrice:current.price,
    providerVolumeRatio:current.providerVolumeRatio,providerYesterdayRatioPercent:current.providerYesterdayRatioPercent,
    receivedAt:current.receivedAt,assembledAt:current.assembledAt,volumeUnit:current.volumeUnit??null,
    actualTotalVerified:!!current.actualTotalVerified,provider:THS_SOURCE,reference:!exact,
    ...(raw.auction_phase?{rawPhase:raw.auction_phase}:{})};
}

export function createHithinkPrivateService({
  env=process.env,clientFactory=createHithinkClient,calendarLoader,now=Date.now
}={}) {
  let client=null;
  if(env.HITHINK_FINANCE_API_KEY)try{client=clientFactory({apiKey:env.HITHINK_FINANCE_API_KEY,maxJsonBytes:8*1024*1024,now});}catch{/* disabled, no secret in logs */}
  const enabled=!!client;
  const cache=new Map(),inflight=new Map(),openingBook=createHithinkOpeningBook(),loadedDays=new Set();
  let openingStore=null;
  if(enabled&&env.HITHINK_OPENING_ARCHIVE_DIR)
    try{openingStore=createHithinkOpeningStore({directory:env.HITHINK_OPENING_ARCHIVE_DIR,rightsRef:env.HITHINK_PRIVATE_DATA_RIGHTS_REF||"hithink-financial-api"});}catch{/* memory only */}
  let archiveIssue=false;
  async function loadOpeningDay(day,thscodes) {
    if(!openingStore||!day)return;
    const codes=thscodes.filter(code=>!loadedDays.has(day+'|'+code));
    if(!codes.length)return;
    try{
      for(const observation of await openingStore.load(day,codes))openingBook.observe(observation);
      for(const code of codes)loadedDays.add(day+'|'+code);
      while(loadedDays.size>1600)loadedDays.delete(loadedDays.values().next().value);
    }catch{archiveIssue=true;}
  }
  const publicCatalog=listHithinkContracts();
  function prune(){
    for(const [k,v] of cache)if(v.expires<now())cache.delete(k);
    let bytes=[...cache.values()].reduce((n,v)=>n+v.bytes,0);
    while(cache.size>80||bytes>4*1024*1024){const k=cache.keys().next().value;bytes-=cache.get(k).bytes;cache.delete(k);}
  }
  async function cachedQuery(endpoint,params){
    const prepared=prepareHithinkRequest(endpoint,params);
    if(prepared.contract.access!=='public')throw new HithinkError('client-only or dump web endpoint');
    const key=endpoint+'?'+new URLSearchParams(Object.entries(prepared.params).sort(([a],[b])=>a.localeCompare(b))).toString();
    prune();
    const old=cache.get(key);if(old&&old.expires>now())return {result:old.result,cached:true};
    if(inflight.has(key))return {result:await inflight.get(key),cached:true};
    const p=client.query(endpoint,prepared.params);inflight.set(key,p);
    try{
      const result=await p;
      // Identical application queries reuse the process cache; no account
      // key, provider payload logs or signed download URLs. Historical CLI
      // archival remains separately permission-gated.
      const bytes=Buffer.byteLength(JSON.stringify(result));
      if(bytes<=512*1024)cache.set(key,{result,bytes,expires:now()+ttlFor(endpoint)});
      prune();return {result,cached:false};
    }finally{inflight.delete(key);}
  }
  async function opening(params){
    if(!Array.isArray(params.codes)||params.codes.length>100||!params.codes.every(isAuctionStock)||new Set(params.codes).size!==params.codes.length)throw new Error('Select at most 100 mainland stock codes');
    if(!params.codes.length)return {tradeDate:currentDay(now()),items:[],source:THS_SOURCE,state:'empty'};
    const thscodes=params.codes.map(code=>code.slice(2)+'.'+code.slice(0,2).toUpperCase()).sort();
    if(typeof calendarLoader!=='function')throw new Error('Trading calendar unavailable');
    const c=await calendarLoader(),dates=c?.data?.dates;
    const t=now(),today=currentDay(t);
    if(c?.stale||!Array.isArray(dates)||dates.length<2||!dates.every((d,i)=>validDate(d)&&(!i||dates[i-1]<d))||today<dates[0]||today>dates.at(-1))return {tradeDate:today,items:[],source:THS_SOURCE,state:'calendar-unverified'};
    const tradeDate=dates.findLast(d=>d<=today),i=dates.indexOf(tradeDate),prior=i>0?dates[i-1]:null;
    let state='outside-window',issue=null;
    await loadOpeningDay(prior,thscodes);await loadOpeningDay(tradeDate,thscodes);
    if(tradeDate===today&&i>0&&t>=stamp(today,'09:15:00')&&t<stamp(today,'09:30:00')){
      const stage=t<stamp(today,'09:25:00')?'live':'final';
      try{
        const {result}=await cachedQuery('/api/a-share/auction/snapshot',{thscodes:thscodes.join(','),stage});
        const observation=normalizeHithinkAuctionObservation(result,{tradeDate:today,verifiedTradingDays:dates});
        const changedFinal=stage==='final'?observation.items.filter(row=>{
          const old=openingBook.record(row.tradeDate,row.thscode);
          return !old||!old.conflict&&(old.stage!=='final'||old.price!==row.price||old.volume!==row.volume||old.amount!==row.amount);
        }):[];
        openingBook.observe(observation);state=stage;
        if(openingStore&&changedFinal.length&&!archiveIssue)try{
          for(const row of changedFinal)await openingStore.save(row);
        }catch{archiveIssue=true;}
      }catch(e){issue=safeIssue(e);state='provider-unavailable';}
    }
    const items=thscodes.map(code=>referenceRow(openingBook,tradeDate,prior,code)).filter(Boolean)
      .filter(r=>r.phase!=='hithink-indicative'||tradeDate===today&&t<stamp(today,'09:25:00')&&t-r.receivedAt<=65000);
    return {tradeDate,previousDay:prior,items,source:THS_SOURCE,state,issue,archive:openingStore&&!archiveIssue?'private-reported-opening-records':archiveIssue?'private-archive-unavailable':'memory-only'};
  }
  async function handle(req,res){
    let pathname;try{pathname=new URL(req.url,'http://local').pathname;}catch{return false;}
    if(!pathname.startsWith(PREFIX))return false;
    const route=pathname.slice(PREFIX.length);
    if(route==='status'&&req.method==='GET'){
      respond(res,200,{enabled,...(enabled?{source:THS_SOURCE}: {})});return true;
    }
    if(!enabled){respond(res,404,{ok:false,error:'same-source integration unavailable'});return true;}
    if(req.method==='POST'&&!sameSiteRequest(req)){respond(res,403,{ok:false,error:'cross-origin request denied'});return true;}
    if(route==='catalog'&&req.method==='GET'){
      respond(res,200,{ok:true,endpoints:publicCatalog,clientOnlyCount:13});return true;
    }
    if(req.method==='POST'&&['query','opening'].includes(route)){
      let body;try{body=await readBody(req);}catch{respond(res,400,{ok:false,error:'invalid request'});return true;}
      try{
        if(route==='opening'){respond(res,200,{ok:true,result:await opening(body)});return true;}
        if(typeof body.endpoint!=='string'||!body.params||typeof body.params!=='object'||Array.isArray(body.params))throw new Error('Invalid endpoint or params');
        const result=await cachedQuery(body.endpoint,body.params);
        respond(res,200,{ok:true,...result});return true;
      }catch(e){
        const issue=safeIssue(e),status=e instanceof HithinkError?(issue.status===429?429:issue.kind.includes('unknown')||issue.kind.includes('client-only')||issue.kind.includes('parameter')?400:502):400;
        // No raw exception strings, query, cookies, provider payload or keys
        // in public diagnostics, and no CORS headers.
        respond(res,status,{ok:false,error:issue.kind,issue});return true;
      }
    }
    respond(res,404,{ok:false,error:'unknown source route'});return true;
  }
  return {handle,enabled};
}
