/** Server-side/interactive private research only. Never import into the Vite client. */
import { readFileSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { unlink, link } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { validatePrivateOutput } from './privateFiles.js';

export const THS_ORIGIN = 'https://fuyao.aicubes.cn';
export const THS_SOURCE = '同花顺金融数据 API';
const catalog = JSON.parse(readFileSync(new URL('../../tools/hithink-data/catalog.json', import.meta.url), 'utf8'));
const byPath = new Map(catalog.endpoints.map(e => [e.path, e]));
const DAY = 86400000;
const dayAt = ms => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
const own = (a,k) => Object.prototype.hasOwnProperty.call(a,k);
const plain = a => !!a && typeof a === 'object' && (Object.getPrototypeOf(a) === Object.prototype || Object.getPrototypeOf(a) === null);
const safeId = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v) ? v : null;
const safeCode = v => Number.isSafeInteger(v) && v>=0 && v<=99999 ? v : null;
const hasControl=(s,space=false)=>[...s].some(c=>c.charCodeAt(0)<(space?33:32)||c.charCodeAt(0)===127);
const validFullCode = v => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}\.[A-Za-z0-9]{1,12}$/.test(v);
export class HithinkError extends Error {
  constructor(kind, details={}) {
    super(`hithink: ${kind}`);
    this.name='HithinkError'; this.kind=kind;
    this.status=safeCode(details.status); this.code=safeCode(details.code);
    this.requestId=safeId(details.requestId);
  }
}
const fail=(kind,details)=>new HithinkError(kind,details);
export const listHithinkContracts = ({domain, includeClientOnly=false}={}) => structuredClone(catalog.endpoints.filter(e=>(includeClientOnly||e.access!=='client-only')&&(!domain||e.domain===domain)));
export const describeHithinkContract = path => byPath.has(path) ? structuredClone(byPath.get(path)) : null;
export const hithinkCatalogProvenance = () => ({provider:catalog.provider,sourceCommit:catalog.sourceCommit,sourceUrl:catalog.sourceUrl,timezone:catalog.timezone});

export function prepareHithinkRequest(path, params={}) {
  const contract=byPath.get(path);
  if(!contract)throw fail('unknown endpoint');
  if(contract.access==='client-only')throw fail('client-only endpoint');
  if(!plain(params))throw fail('invalid parameters');
  const allowed=new Map(contract.params.map(p=>[p.name,p]));
  const query=new URLSearchParams();
  for(const key of Object.keys(params)) {
    const p=allowed.get(key), raw=params[key];
    if(!p)throw fail('unknown parameter');
    if(!['string','number','boolean'].includes(typeof raw))throw fail('invalid parameter type');
    if(typeof raw==='number'&&!Number.isFinite(raw))throw fail('invalid parameter value');
    const v=String(raw);
    if(v.length>16000||hasControl(v))throw fail('invalid parameter value');
    if((p.type==='integer'||p.type==='long')&&(!/^-?\d+$/.test(v)||!Number.isSafeInteger(Number(v))))throw fail('invalid integer');
    if(p.type==='number'&&(!v.trim()||!Number.isFinite(Number(v))))throw fail('invalid number');
    if(p.type==='boolean'&&!['true','false'].includes(v))throw fail('invalid boolean');
    if(p.enum?.length&&!p.enum.includes(v))throw fail('invalid or client-only enum');
    if(p.required&&!v.trim())throw fail('required parameter empty');
    if(key==='thscode') {
      const codes=path==='/api/fund/market/snapshot'?v.split(','):[v];
      if(codes.length>100||!codes.every(validFullCode))throw fail('complete thscode required');
    }
    if(key==='thscodes') {
      const codes=v.split(',');
      const max=path.endsWith('/auction/snapshot')?100:path.endsWith('-batch')?10:path.endsWith('/anomaly-analysis-stock')||path.endsWith('/auction-stock-opportunities')?50:100;
      if(!codes.length||codes.length>max||!codes.every(validFullCode))throw fail('invalid thscodes or batch size');
    }
    if(key==='interval'&&/\/(prices|market)\/historical(?:-batch)?$/.test(path)) {
      const allowedPeriods=path.startsWith('/api/a-share/')&&path.endsWith('-batch')?['1d','1w','1mo']:['1d'];
      if(!allowedPeriods.includes(v))throw fail('unsupported historical interval');
    }
    if(key==='adjust'&&!['none','forward','backward'].includes(v))throw fail('unsupported adjustment');
    if(['limit','page','size','offset'].includes(key)&&/^-?\d+$/.test(v)) {
      const n=Number(v);
      if(n<(key==='offset'?0:1))throw fail('invalid pagination');
      if(key==='size'&&path.includes('/special-data/limit-')&&n>200)throw fail('invalid pool page size');
      if(key==='limit'&&path==='/api/meta/tickers/search'&&n>50)throw fail('invalid search limit');
      if(key==='limit'&&path==='/api/meta/tickers/list'&&n>10000)throw fail('invalid list limit');
    }
    query.append(key,v);
  }
  for(const p of contract.params)if(p.required&&!own(params,p.name))throw fail('missing required parameter');
  const isDerivative=/^\/api\/(futures|options)\/prices\//.test(path);
  if(isDerivative&&path.endsWith('/intraday')&&query.has('trade_date')&&query.get('trade_date')!=='0')throw fail('client-only historical intraday');
  if(isDerivative&&path.endsWith('/daily')&&query.has('time_period')&&query.get('time_period')!=='day_1')throw fail('client-only intraday K-line');
  if(isDerivative&&path.endsWith('/daily')&&query.has('start')!==query.has('end'))throw fail('date range must be paired');
  if(query.has('start')&&query.has('end')&&['long','integer'].includes(allowed.get('start')?.type)&&['long','integer'].includes(allowed.get('end')?.type)) {
    const start=Number(query.get('start')),end=Number(query.get('end'));
    if(start<0||end<start)throw fail('invalid date range');
    if(path.includes('/prices/historical')&&end-start>3660*DAY)throw fail('history window exceeds ten years');
  }
  const url=new URL(path,THS_ORIGIN);
  url.search=query.toString();
  return {contract:structuredClone(contract),url,params:Object.fromEntries(query)};
}

async function boundedJson(response,maxBytes) {
  const size=Number(response.headers?.get('content-length'));
  if(Number.isFinite(size)&&size>maxBytes)throw fail('response too large');
  if(!response.body)throw fail('missing response body');
  const reader=response.body.getReader();
  let length=0;const chunks=[];
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>maxBytes){ await reader.cancel(); throw fail('response too large'); }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch(e){ if(e instanceof HithinkError)throw e;throw fail('invalid response JSON'); }
  finally{reader.releaseLock();}
}

function signedDownloadUrl(raw,expiresAt,now) {
  let u;try{u=new URL(raw);}catch{throw fail('invalid signed download URL');}
  const expiry=Date.parse(expiresAt);
  // Official contract: a short-lived S3 URL. Fail closed on non-S3, HTTP,
  // userinfo, local-address or redirect targets; never pass the API key here.
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||
     !/(^|\.)s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com(?:\.cn)?$/i.test(u.hostname)||
     !u.searchParams.has('X-Amz-Signature')||!Number.isFinite(expiry)||expiry<=now)throw fail('invalid or expired signed download URL');
  return u;
}

export function createHithinkClient({
  apiKey, maxRequestsPerDay=null, minIntervalMs=0, timeoutMs=15000, maxJsonBytes=32*1024*1024,
  fetchImpl=globalThis.fetch, now=Date.now, sleep=ms=>new Promise(r=>setTimeout(r,ms))
}={}) {
  if(typeof apiKey!=='string'||!apiKey.trim()||hasControl(apiKey,true))throw fail('private API key not configured');
  // Optional explicitly known account limits (CLI). The application follows
  // the provider's actual 429 signals instead of inventing quota/rate values.
  if((maxRequestsPerDay!==null&&(!Number.isSafeInteger(maxRequestsPerDay)||maxRequestsPerDay<1))||!Number.isSafeInteger(minIntervalMs)||minIntervalMs<0||
     !Number.isSafeInteger(timeoutMs)||timeoutMs<1000||!Number.isSafeInteger(maxJsonBytes)||maxJsonBytes<1024)throw fail('verified account request limits required');
  let currentDay=null,count=0,lastStart=-Infinity,blockedUntil=0,dailyBlocked=null,authBlocked=false,tail=Promise.resolve(),backoffMs=1000;
  const denied=new Set();
  const enqueue=fn=>{const p=tail.then(fn);tail=p.catch(()=>{});return p;};
  function inspectLimits(t,path) {
    const day=dayAt(t);
    if(currentDay!==day){currentDay=day;count=0;}
    if(authBlocked)throw fail('authentication stopped');
    if(denied.has(path))throw fail('endpoint permission stopped');
    if(dailyBlocked===day||(maxRequestsPerDay!==null&&count>=maxRequestsPerDay))throw fail('daily request budget stopped',{status:429,code:4001});
    if(t<blockedUntil)throw fail('rate-limit cooldown',{status:429,code:4001});
  }
  async function requestPrepared(prepared) {
    const path=prepared.contract.path;
    inspectLimits(now(),path);
    const wait=minIntervalMs-(now()-lastStart);
    if(wait>0)await sleep(wait);
    const requestedAt=now();inspectLimits(requestedAt,path);
    lastStart=requestedAt; count++;
    let response;
    try{response=await fetchImpl(prepared.url,{method:'GET',headers:{'X-api-key':apiKey,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});}
    catch{throw fail('network request failed');}
    let body=null;
    try{body=await boundedJson(response,maxJsonBytes);}catch(e){
      if(response.status===200)throw e;
    }
    const id=safeId(body?.request_id),code=safeCode(body?.code),details={status:response.status,code,requestId:id};
    if(response.status===401||response.status===403||[2001,2002,2003].includes(code)){authBlocked=true;throw fail('authentication or access refused',details);}
    if(code===2004){denied.add(path);throw fail('endpoint permission refused',details);}
    if(response.status===429||code===4001){
      if(body?.message==='daily_limited')dailyBlocked=dayAt(now());
      else{
        const retry=response.headers?.get('retry-after');
        const retryAt=retry&&/^\d+$/.test(retry)?now()+Number(retry)*1000:Date.parse(retry);
        blockedUntil=Number.isFinite(retryAt)&&retryAt>now()?retryAt:now()+backoffMs;
        backoffMs=Math.min(backoffMs*2,60000);
      }
      throw fail(body?.message==='daily_limited'?'daily limit reached':'rate limited',details);
    }
    if(response.status!==200||code!==0||!plain(body)||!own(body,'data'))throw fail('provider refused or invalid envelope',details);
    if(body.data===null||typeof body.data!=='object')throw fail('missing provider data',details);
    backoffMs=1000;
    return {provider:THS_SOURCE,endpoint:path,query:prepared.params,requestId:id,requestedAt,receivedAt:now(),data:body.data};
  }
  function query(path,params) {
    const req=prepareHithinkRequest(path,params);
    if(req.contract.access==='public-dump')throw fail('use private dump download, never return signed URL');
    return enqueue(()=>requestPrepared(req));
  }
  function downloadDump(path,target,{maxBytes=3*1024**3}={}) {
    const req=prepareHithinkRequest(path,{});
    if(req.contract.access!=='public-dump')throw fail('not a dump endpoint');
    if(typeof target!=='string'||!Number.isSafeInteger(maxBytes)||maxBytes<8)throw fail('invalid dump output');
    return enqueue(async()=>{
      // Confirm output target unused before obtaining any short-lived secret.
      const file=await validatePrivateOutput(target);
      const bundle=await requestPrepared(req);
      const url=signedDownloadUrl(bundle.data.presigned_url,bundle.data.presigned_url_expires_at,now());
      const temp=file+'.partial-'+randomUUID();
      try{
        const response=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(300000)});
        if(response.status!==200||!response.body)throw fail('dump download refused',{status:response.status});
        const declared=Number(response.headers?.get('content-length'));
        if(Number.isFinite(declared)&&declared>maxBytes)throw fail('dump too large');
        let bytes=0,first=Buffer.alloc(0),last=Buffer.alloc(0);
        const check=new Transform({transform(chunk,_enc,cb){
          bytes+=chunk.length;if(bytes>maxBytes)return cb(fail('dump too large'));
          if(first.length<4)first=Buffer.concat([first,chunk]).subarray(0,4);
          last=Buffer.concat([last,chunk.subarray(-4)]).subarray(-4); cb(null,chunk);
        }});
        await pipeline(Readable.fromWeb(response.body),check,createWriteStream(temp,{flags:'wx',mode:0o600}));
        if(bytes<12||first.toString()!=='PAR1'||last.toString()!=='PAR1'||(response.headers?.has('content-length')&&bytes!==declared))throw fail('incomplete or non-Parquet download');
        // Atomic no-replace publication, even when another process creates the
        // target after the initial existence check.
        await link(temp,file); await unlink(temp);
        return {provider:THS_SOURCE,endpoint:path,requestId:bundle.requestId,bytes};
      }catch(e){await unlink(temp).catch(()=>{});if(e instanceof HithinkError)throw e;throw fail('dump download or write failed');}
    });
  }
  return {query,downloadDump,status:()=>({used:count,limit:maxRequestsPerDay,day:currentDay,dailyBlocked:dailyBlocked===dayAt(now()),authBlocked,blockedUntil,denied:[...denied]})};
}
