import http from 'node:http';
import { createHash } from 'node:crypto';
import { createAppServer } from '../server/index.js';
import { createHithinkPrivateService } from '../server/hithink/privateService.js';
import { THS_SOURCE, HithinkError } from '../server/hithink/client.js';
import { createHithinkPrivateApi, createHithinkOpeningDisplay } from '../src/js/services/hithinkPrivateApi.js';

const OWNER='synthetic-owner-token-012345678901234567890123456789012345678901234567890123456789';
const HASH=createHash('sha256').update(OWNER).digest('hex');
const SECRET='a'.repeat(64);
const KEY='synthetic-private-key-never-actual';
function loopbackFetch(raw,opts={}){
  const u=new URL(raw);
  if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('test HTTP only permits explicit loopback');
  return new Promise((resolve,reject)=>{
    const req=http.request(u,{method:opts.method??'GET',headers:opts.headers??{}},res=>{
      let data='';res.setEncoding('utf8');res.on('data',d=>{data+=d;});res.on('end',()=>resolve({status:res.statusCode,
        headers:{get:name=>{const v=res.headers[name.toLowerCase()];return Array.isArray(v)?v[0]:v??null;}},
        json:async()=>JSON.parse(data),text:async()=>data}));
    });
    req.on('error',reject);req.end(opts.body);
  });
}
const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
const ms=(day,clock)=>Date.parse(day+'T'+clock+'+08:00');
async function withServer(fn){
  let now=ms(dates[1],'09:26:00'),apiCalls=0,calendarCalls=0,volume=100,error=null;
  // Real HTTP server and cookie protocol on loopback; only injected upstream
  // data is synthetic. No environment real secret or live network.
  let svc=null;
  const server=createAppServer({privateHithink:{handle:(req,res)=>svc.handle(req,res)}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  svc=createHithinkPrivateService({env:{HITHINK_PRIVATE_ORIGIN:origin,HITHINK_OWNER_TOKEN_SHA256:HASH,HITHINK_SESSION_SECRET:SECRET,HITHINK_FINANCE_API_KEY:KEY},
    allowInsecureLoopback:true,now:()=>now,calendarLoader:async()=>{calendarCalls++;return {stale:false,data:{dates}};},clientFactory:config=>{
      if(config.apiKey!==KEY)throw Error('synthetic configuration not passed');
      return {query:async(endpoint,query)=>{
        apiCalls++;if(error)throw error;
        const requestAt=now;now+=100;
        const isAuction=endpoint.endsWith('/auction/snapshot');
        const data=isAuction?{timestamp:requestAt+50,auction_phase:query.stage,data_status:'ready',item:query.thscodes.split(',').map(thscode=>({
          thscode,auction_price:10,auction_volume:volume,auction_amount:volume*10,auction_volume_ratio:999
        }))}:{timestamp:requestAt,item:[{thscode:'600519.SH',last_price:10,price_change:0,price_change_ratio_pct:0,volume:1}]};
        return {provider:THS_SOURCE,endpoint,query,requestId:'synthetic-request',requestedAt:requestAt,receivedAt:now,data};
      },status:()=>({used:apiCalls})};
    }});
  const request=async(path,{body,cookie,requestOrigin=origin,host,method}={})=>{
    const headers={};
    if(body!==undefined)Object.assign(headers,{'content-type':'application/json',origin:requestOrigin,'sec-fetch-site':'same-origin'});
    if(cookie)headers.cookie=cookie;
    if(host)headers.host=host;
    const r=await loopbackFetch(origin+'/api/hithink/'+path,{method:method??(body===undefined?'GET':'POST'),headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,headers:r.headers,body:await r.json()};
  };
  const login=async()=>{const r=await request('login',{body:{token:OWNER}});return r.headers.get('set-cookie')?.split(';')[0];};
  try{await fn({request,login,getCalls:()=>apiCalls,getCalendarCalls:()=>calendarCalls,setNow:n=>{now=n;},setVolume:v=>{volume=v;},setError:e=>{error=e;}});}
  finally{await new Promise(resolve=>server.close(resolve));}
}
QUnit.module('Private THS runtime authentication and opening integration');
QUnit.test('production Node default private route disabled and does not expose diagnostics or credential values',async assert=>{
  const disabled=createHithinkPrivateService({env:{}});
  const s=createAppServer({privateHithink:disabled});
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+s.address().port;
  try{
    const r=await loopbackFetch(origin+'/api/hithink/status');assert.deepEqual(await r.json(),{enabled:false,authenticated:false});
    assert.strictEqual(r.headers.get('cache-control'),'private, no-store, max-age=0');
    const auth=await loopbackFetch(origin+'/api/hithink/query',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({endpoint:'/api/a-share/prices/snapshot',params:{thscodes:'600519.SH'}})});
    assert.strictEqual(auth.status,404);
    const normal=await loopbackFetch(origin+'/api/cache/health');assert.strictEqual(normal.status,200,'existing route works unchanged');
  }finally{await new Promise(resolve=>s.close(resolve));}
});
QUnit.test('anonymous, wrong Host/Origin, invalid token, forged cookie cannot consume Key; real login cookie authenticates queries',async assert=>{
  await withServer(async({request,login,getCalls})=>{
    const anon=await request('status');assert.deepEqual(anon.body,{enabled:true,authenticated:false});
    const plan={endpoint:'/api/a-share/prices/snapshot',params:{thscodes:'600519.SH'}};
    assert.strictEqual((await request('query',{body:plan})).status,401);
    assert.strictEqual((await request('login',{body:{token:OWNER},requestOrigin:'https://other.invalid'})).status,403);
    assert.strictEqual((await request('login',{body:{token:'wrong'}})).status,401);
    assert.strictEqual((await request('catalog')).status,401);
    assert.strictEqual((await request('query',{body:plan,cookie:'market-ths-loopback-test=fake.fake'})).status,401);
    assert.strictEqual(getCalls(),0);
    const session=await request('login',{body:{token:OWNER}}),cookie=session.headers.get('set-cookie').split(';')[0];
    assert.strictEqual(session.status,200);assert.ok(session.headers.get('set-cookie').includes('HttpOnly'));
    assert.ok(session.headers.get('set-cookie').includes('SameSite=Strict'));assert.notOk(cookie.includes(OWNER));assert.notOk(cookie.includes(KEY));
    const status=await request('status',{cookie});assert.ok(status.body.authenticated);assert.notOk(JSON.stringify(status.body).includes(KEY));
    const catalog=await request('catalog',{cookie});assert.strictEqual(catalog.body.endpoints.length,116);
    assert.strictEqual(catalog.body.clientOnlyCount,13);
    assert.strictEqual((await request('query',{body:plan,cookie,requestOrigin:'https://other.invalid'})).status,403);
    const result=await request('query',{body:plan,cookie});assert.strictEqual(result.status,200);assert.strictEqual(result.body.result.provider,THS_SOURCE);
    assert.notOk(result.headers.get('access-control-allow-origin'));assert.strictEqual(result.headers.get('cache-control'),'private, no-store, max-age=0');
    assert.notOk(JSON.stringify(result.body).includes(KEY));assert.strictEqual(getCalls(),1);
    const repeat=await request('query',{body:plan,cookie});assert.ok(repeat.body.cached);assert.strictEqual(getCalls(),1);
    const otherCookie=await login();assert.ok(otherCookie);assert.strictEqual((await request('query',{body:plan,cookie:otherCookie})).status,200);assert.strictEqual(getCalls(),1);
    const logout=await request('logout',{body:{},cookie});assert.strictEqual(logout.status,200);assert.ok(logout.headers.get('set-cookie').includes('Max-Age=0'));
    assert.strictEqual((await request('query',{body:plan,cookie})).status,401,'replayed logged-out session revoked');
  });
});
QUnit.test('provider refusal distinct from owner logout, client-only and dump web denied without consuming provider',async assert=>{
  await withServer(async({request,login,getCalls,setError,setNow})=>{
    const cookie=await login();
    assert.strictEqual((await request('query',{cookie,body:{endpoint:'/api/a-share/high-frequency/historical',params:{}}})).status,400);
    assert.strictEqual((await request('query',{cookie,body:{endpoint:'/api/dump/market-dumps/daily-k/download-url',params:{}}})).status,400);
    assert.strictEqual(getCalls(),0);
    setError(new HithinkError('authentication or access refused',{status:403,code:2003}));
    const r=await request('query',{cookie,body:{endpoint:'/api/a-share/prices/snapshot',params:{thscodes:'600519.SH'}}});
    assert.strictEqual(r.status,502);assert.strictEqual(r.body.issue.status,403);assert.ok((await request('status',{cookie})).body.authenticated);
    setNow(ms(dates[2],'09:26:00'));
    setError(new HithinkError('daily limit reached',{status:429,code:4001}));
    const denied=await request('query',{cookie,body:{endpoint:'/api/a-share/prices/snapshot',params:{thscodes:'000001.SZ'}}});
    assert.strictEqual(denied.status,429);assert.strictEqual(denied.body.issue.code,4001);
  });
});
QUnit.test('opening does not call on holiday or outside window, captures official live/final selected symbol, computes own adjacent-day reference and blocks conflict',async assert=>{
  await withServer(async({request,login,getCalls,setVolume,setNow,getCalendarCalls})=>{
    const cookie=await login(),body={codes:['sh600519']};
    setNow(ms('2027-01-01','09:26:00'));
    const holiday=await request('opening',{cookie,body});assert.strictEqual(holiday.body.result.state,'outside-window');assert.strictEqual(getCalls(),0);
    setNow(ms(dates[1],'09:14:59'));
    await request('opening',{cookie,body});assert.strictEqual(getCalls(),0);
    setNow(ms(dates[1],'09:26:00'));
    const prior=await request('opening',{cookie,body});assert.strictEqual(prior.body.result.state,'final');
    assert.strictEqual(prior.body.result.items[0].value,null);assert.strictEqual(prior.body.result.items[0].reportedVolume,100);
    setNow(ms(dates[2],'09:15:00'));setVolume(150);
    const live=await request('opening',{cookie,body});assert.strictEqual(live.body.result.items[0].phase,'hithink-indicative');assert.strictEqual(live.body.result.items[0].value,1.5);
    setNow(ms(dates[2],'09:25:00'));setVolume(250);
    const final=await request('opening',{cookie,body});assert.strictEqual(final.body.result.state,'final');
    assert.strictEqual(final.body.result.previousDay,dates[1]);assert.strictEqual(final.body.result.items[0].value,2.5);
    assert.strictEqual(final.body.result.items[0].providerVolumeRatio,999);assert.strictEqual(final.body.result.items[0].actualTotalVerified,false);
    setNow(ms(dates[2],'09:26:00'));setVolume(300);
    const conflict=await request('opening',{cookie,body});assert.strictEqual(conflict.body.result.items[0].blockedReason,'hithink-conflict');
    setNow(ms(dates[2],'09:30:00'));const closed=await request('opening',{cookie,body});
    assert.strictEqual(closed.body.result.items[0].blockedReason,'hithink-conflict');assert.strictEqual(getCalls(),4);
    assert.ok(getCalendarCalls()>0);
    assert.strictEqual((await request('opening',{cookie,body:{codes:['hk00001']}})).status,400);
    assert.strictEqual(getCalls(),4);
  });
});
QUnit.test('private browser session memory only, stale virtual expires, failed day stops new calls, logout clears licensed data',async assert=>{
  const store=new Map();let requests=0;
  const replies={enabled:true,authenticated:false};let openingReply=null;
  const fakeStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  const api=createHithinkPrivateApi({storage:fakeStorage,fetchFn:async(url,options)=>{
    if(url.endsWith('/status'))return new Response(JSON.stringify(replies));
    if(url.endsWith('/login')){assert.deepEqual(JSON.parse(options.body),{token:OWNER});return new Response(JSON.stringify({ok:true,authenticated:true}));}
    if(url.endsWith('/logout'))return new Response(JSON.stringify({ok:true,authenticated:false}));
    if(url.endsWith('/opening')){requests++;return new Response(JSON.stringify(openingReply));}
    throw Error('unexpected route');
  }});
  let now=new Date(ms(dates[2],'09:24:00'));const book=createHithinkOpeningDisplay(api,{clock:()=>now});
  await book.refresh(['sh600519'],{tradeDay:dates[2]});assert.strictEqual(requests,0);
  await api.login(OWNER);assert.ok(api.authenticated());assert.strictEqual(store.size,1);assert.notOk([...store.values()].includes(OWNER));
  openingReply={ok:true,result:{tradeDate:dates[2],state:'live',items:[{code:'sh600519',day:dates[2],phase:'hithink-indicative',value:1.5,receivedAt:now.getTime()}]}};
  await book.refresh(['sh600519'],{tradeDay:dates[2]});assert.strictEqual(book.lookup('sh600519',dates[2]).value,1.5);
  now=new Date(ms(dates[2],'09:25:00'));assert.strictEqual(book.lookup('sh600519',dates[2]),null);
  openingReply={ok:true,result:{tradeDate:dates[2],state:'provider-unavailable',items:[],issue:{status:429,code:4001}}};
  await book.refresh(['sh600519'],{tradeDay:dates[2]});assert.ok(book.failed());
  now=new Date(ms(dates[2],'09:26:00'));await book.refresh(['sh600519'],{tradeDay:dates[2]});assert.strictEqual(requests,2);
  await api.logout();book.clear();assert.notOk(api.authenticated());assert.strictEqual(store.size,0);assert.strictEqual(book.lookup('sh600519',dates[2]),null);
});
QUnit.test('configured HTTPS production cookie is host-only Secure and wrong Host cannot enable auth',async assert=>{
  const origin='https://market.yagu.ddns-ip.net';
  const svc=createHithinkPrivateService({env:{HITHINK_PRIVATE_ORIGIN:origin,HITHINK_OWNER_TOKEN_SHA256:HASH,HITHINK_SESSION_SECRET:SECRET,HITHINK_FINANCE_API_KEY:KEY},
    clientFactory:()=>({query:async()=>{throw Error('unneeded');}})});
  const server=createAppServer({privateHithink:svc});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/api/hithink/login';
    const opts={method:'POST',body:JSON.stringify({token:OWNER}),headers:{'content-type':'application/json',origin,host:'market.yagu.ddns-ip.net'}};
    const ok=await loopbackFetch(url,opts);assert.strictEqual(ok.status,200);
    const cookie=ok.headers.get('set-cookie');
    assert.ok(cookie.startsWith('__Host-market-ths='));assert.ok(cookie.includes('Secure;'));assert.ok(cookie.includes('Path=/'));assert.notOk(cookie.includes('Domain='));
    const denied=await loopbackFetch(url,{...opts,headers:{...opts.headers,host:'market.yagu.us.ci'}});assert.strictEqual(denied.status,404);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

QUnit.test('optional authorized private archive persists compact provider-reported final and conflict across restart, never claims confirmed execution',async assert=>{
  const {mkdtemp,rm,readFile,stat}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createHithinkOpeningStore}=await import('../server/hithink/openingStore.js');
  const dir=await mkdtemp(join(tmpdir(),'ths-runtime-archive-'));
  const day=dates[2],receivedAt=ms(day,'09:26:00');
  const raw={stage:'final',tradeDate:day,thscode:'600519.SH',code:'sh600519',price:10,volume:10,amount:100,
    receivedAt,assembledAt:receivedAt-100,actualTotalVerified:true,raw:{unneeded:'raw provider field'}};
  try{
    assert.throws(()=>createHithinkOpeningStore({directory:dir}),/authorization/);
    const a=createHithinkOpeningStore({directory:dir,rightsRef:'synthetic-private-research'});
    await a.save(raw);await a.save(raw);
    const p=join(dir,day+'.600519.SH.json');const bytes=await readFile(p,'utf8');
    assert.notOk(bytes.includes('raw provider field'));assert.notOk(JSON.parse(bytes).actualTotalVerified);
    if(process.platform!=='win32')assert.strictEqual((await stat(p)).mode&0o777,0o600);
    await a.save({...raw,volume:11,amount:110});
    assert.strictEqual(await readFile(p,'utf8'),bytes,'earliest raw series preserved; conflict separate');
    const restarted=createHithinkOpeningStore({directory:dir,rightsRef:'synthetic-private-research'});
    const got=await restarted.load(day,['600519.SH']);assert.strictEqual(got.length,2);assert.strictEqual(got[1].items[0].volume,11);
  }finally{await rm(dir,{recursive:true,force:true});}
});
QUnit.test('public data proxy retains response bytes but cannot execute upstream active markup under same owner origin or forward cookie',async assert=>{
  const original=globalThis.fetch,body='<script>unsafe fixture</script>';let sent=null;
  const server=createAppServer({privateHithink:createHithinkPrivateService({env:{}})});
  try{
    globalThis.fetch=async(_url,opts)=>{sent=opts;return new Response(body,{status:200,headers:{'content-type':'text/html; charset=UTF-8'}});};
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const r=await loopbackFetch('http://127.0.0.1:'+server.address().port+'/api/tencent/q=sh600519',
      {headers:{cookie:'__Host-market-ths=synthetic-owner-cookie',authorization:'synthetic-header'}});
    assert.strictEqual(r.status,200);assert.strictEqual(await r.text(),body);
    assert.strictEqual(r.headers.get('content-type'),'text/plain; charset=UTF-8');assert.ok(r.headers.get('content-security-policy').includes('sandbox'));
    assert.notOk(JSON.stringify(sent.headers).includes('synthetic-owner-cookie'));assert.notOk(JSON.stringify(sent.headers).includes('synthetic-header'));
  }finally{globalThis.fetch=original;await new Promise(resolve=>server.close(resolve));}
});
