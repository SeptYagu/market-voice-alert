import { createHithinkClient, listHithinkContracts, describeHithinkContract, prepareHithinkRequest, THS_SOURCE, HithinkError } from '../server/hithink/client.js';
import { normalizeHithinkPriceSnapshot, normalizeHithinkHistory, normalizeHithinkCalendar, normalizeHithinkPool, normalizeHithinkDragonTiger,
  normalizeHithinkAuctionObservation, qualifyHithinkOpening, computeHithinkOpeningRatio, createHithinkOpeningBook,
  normalizeHithinkMetadata, normalizeHithinkDerivativeIntraday, normalizeHithinkDerivativeSchedule, evaluateHithinkDailyReplacement } from '../server/hithink/adapters.js';
import { captureHithinkOpening, archiveQualifiedCapture } from '../server/hithink/openingCapture.js';
import { runDailyResearch } from '../server/hithink/research.js';
import { validatePrivateOutput, writePrivateFile, readPrivateJson } from '../server/hithink/privateFiles.js';
import { renderPrivateReport } from '../server/hithink/report.js';
import { mkdtemp, readFile, stat, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixtureKey='synthetic-fixture-key-never-real';
const tm=(day,time='00:00:00')=>Date.parse(day+'T'+time+'+08:00');
const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
const envelope=data=>new Response(JSON.stringify({code:0,request_id:'synthetic-request',message:'success',data}),{status:200});
const result=(endpoint,query,data,requestedAt=tm(dates[2],'09:26:00'),receivedAt=requestedAt+100)=>({provider:THS_SOURCE,endpoint,query,data,requestedAt,receivedAt,requestId:'synthetic-request'});
function fakeClock(initial=tm(dates[2],'09:26:00')){
  let t=initial;return {now:()=>t,sleep:async ms=>{t+=ms;},advance:ms=>{t+=ms;}};
}
function client(fetchImpl,clock=fakeClock(),opts={}){
  return createHithinkClient({apiKey:fixtureKey,maxRequestsPerDay:500,minIntervalMs:250,fetchImpl,now:clock.now,sleep:clock.sleep,...opts});
}
const mockShape=x=>Array.isArray(x)?x.map(mockShape):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,mockShape(v)])):x==='number'?1:x==='string'?'SYNTHETIC':x==='boolean'?false:null;
const auction=(day,volume,stage='final',time='09:26:00',extra={})=>{
  const at=tm(day,time);
  return result('/api/a-share/auction/snapshot',{thscodes:'600519.SH',stage},{timestamp:at+50,auction_phase:stage,data_status:'ready',total:1,item:[
    {thscode:'600519.SH',auction_price:10,auction_volume:volume,auction_amount:volume*10,auction_volume_ratio:999,...extra}]},at,at+100);
};
const evidence=(day,volume)=>({type:'independent-final-opening-match',tradeDate:day,thscode:'600519.SH',volumeUnit:'share',executedShares:volume,executedPrice:10});
const historyPath='/api/a-share/prices/historical-batch';
const bar=(day,open,close)=>({date_ms:tm(day),open_price:open,close_price:close,high_price:Math.max(open,close)+1,low_price:Math.min(open,close)-1,volume:1000,turnover:10000});

QUnit.module('Official THS private integration, pinned contracts');
QUnit.test('all 129 discoverable, 116 public/dump and 13 explicitly blocked; 135 documented public query formats',assert=>{
  const all=listHithinkContracts({includeClientOnly:true}),pub=listHithinkContracts();
  assert.strictEqual(all.length,129);assert.strictEqual(pub.length,116);
  assert.strictEqual(pub.filter(e=>e.access==='public').length,113);assert.strictEqual(pub.filter(e=>e.access==='public-dump').length,3);
  assert.strictEqual(new Set(all.map(e=>e.path)).size,129);
  let examples=0;
  for(const item of all){
    assert.ok(item.docSha256.length===64&&item.documentedQueries.length&&item.responseExampleShape.length,item.path);
    if(item.access==='client-only'){assert.throws(()=>prepareHithinkRequest(item.path,item.documentedQueries[0]),/client-only/);continue;}
    for(const q of item.documentedQueries){
      const plan=prepareHithinkRequest(item.path,q);
      assert.strictEqual(plan.url.origin,'https://fuyao.aicubes.cn');assert.deepEqual(plan.params,q);examples++;
    }
  }
  assert.strictEqual(examples,135);
  assert.ok(describeHithinkContract('/api/a-share/auction/snapshot').params.find(p=>p.name==='stage'));
  assert.throws(()=>prepareHithinkRequest('https://unrelated.invalid/api/a-share/auction/snapshot',{}),/unknown endpoint/);
});
QUnit.test('113 ordinary public endpoints use exact request transport, documented envelope shapes and no implicit pagination',async assert=>{
  const entries=listHithinkContracts().filter(e=>e.access==='public');
  const map=new Map(entries.map(e=>[e.path,e]));
  const seen=[];
  const c=client(async(url,options)=>{
    const e=map.get(url.pathname);seen.push(url.pathname);
    assert.ok(e,'allowlist endpoint');assert.strictEqual(url.origin,'https://fuyao.aicubes.cn');
    assert.strictEqual(options.method,'GET');assert.strictEqual(options.headers['X-api-key'],fixtureKey);
    assert.strictEqual(options.redirect,'error');
    assert.deepEqual(Object.fromEntries(url.searchParams),e.documentedQueries[0],'exact documented query');
    return envelope(mockShape(e.responseExampleShape[0].data));
  });
  for(const e of entries){
    const r=await c.query(e.path,e.documentedQueries[0]);
    assert.strictEqual(r.provider,THS_SOURCE);assert.strictEqual(r.endpoint,e.path);assert.deepEqual(r.data,mockShape(e.responseExampleShape[0].data));
    assert.notOk(JSON.stringify(r).includes(fixtureKey));
  }
  assert.strictEqual(seen.length,113);assert.strictEqual(c.status().used,113);
});
QUnit.test('reject forbidden parameters, client-only periods, batch overflow, no guessing identity',assert=>{
  const path='/api/a-share/auction/snapshot';
  assert.throws(()=>prepareHithinkRequest(path,{}),/missing required/);
  assert.throws(()=>prepareHithinkRequest(path,{thscodes:'600519.SH',stage:'invalid'}),/enum/);
  assert.throws(()=>prepareHithinkRequest(path,{thscodes:'600519.SH',date:'2027-01-04'}),/unknown parameter/);
  assert.throws(()=>prepareHithinkRequest(path,{thscodes:'600519'}),/thscodes/);
  assert.throws(()=>prepareHithinkRequest(path,{thscodes:Array(101).fill('600519.SH').join(',')}),/batch size/);
  assert.throws(()=>prepareHithinkRequest('/api/futures/prices/intraday',{thscode:'CU2601.SHF',trade_date:'20261231'}),/client-only/);
  assert.throws(()=>prepareHithinkRequest('/api/options/prices/daily',{thscode:'CU2601.SHF',time_period:'min_1'}),/client-only/);
  assert.throws(()=>prepareHithinkRequest('/api/futures/prices/daily',{thscode:'CU2601.SHF',start:'1'}),/paired/);
  assert.throws(()=>prepareHithinkRequest('/api/a-share-index/prices/historical-batch',{thscodes:'000001.SH',interval:'1w',start:0,end:1}),/interval/);
  assert.throws(()=>prepareHithinkRequest('/api/a-share/prices/historical',{thscode:'600519.SH',interval:'1m',start:0,end:1}),/interval/);
  assert.throws(()=>prepareHithinkRequest('/api/meta/tickers/search',{q:'x',limit:51}),/limit/);
  assert.ok(prepareHithinkRequest('/api/fund/market/snapshot',{thscode:'510300.SH,161725.SZ'}));
  assert.strictEqual(createHithinkClient({apiKey:fixtureKey}).status().limit,null,'no invented daily request budget');
  assert.throws(()=>createHithinkClient({apiKey:'',maxRequestsPerDay:1,minIntervalMs:1000}),/not configured/);
});
QUnit.test('private transport denial and limits stop; no retries, no secret/error leakage, next-day reset',async assert=>{
  const path='/api/meta/tickers/search',q={q:'600519.SH'};
  let calls=0;
  const f=fakeClock();
  const c=client(async()=>{calls++;return new Response(JSON.stringify({code:4001,message:'daily_limited',request_id:'safe-id',data:null}),{status:429});},f);
  await assert.rejects(c.query(path,q),/daily limit reached/);
  await assert.rejects(c.query(path,q),/daily request budget stopped/);
  assert.strictEqual(calls,1);f.advance(86400000);await assert.rejects(c.query(path,q),/daily limit reached/);assert.strictEqual(calls,2);
  let fast=0;const clock=fakeClock();
  const rate=client(async()=>{fast++;return new Response(JSON.stringify({code:4001,message:'rate_limited',data:null}),{status:429,headers:{'retry-after':'120'}});},clock);
  await assert.rejects(rate.query(path,q),/rate limited/);await assert.rejects(rate.query(path,q),/cooldown/);
  assert.strictEqual(fast,1);clock.advance(120000);await assert.rejects(rate.query(path,q),/rate limited/);assert.strictEqual(fast,2);
  let denied=0;
  const refuse=client(async()=>{denied++;return new Response('refused '+fixtureKey,{status:403});});
  try{await refuse.query(path,q);assert.ok(false);}catch(e){assert.ok(e instanceof HithinkError);assert.strictEqual(e.status,403);assert.notOk(e.message.includes(fixtureKey));}
  await assert.rejects(refuse.query('/api/a-share/calendar/trading-days',{}),/authentication stopped/);assert.strictEqual(denied,1);
  let partial=0;
  const scoped=client(async(url)=>{partial++;return url.pathname===path?new Response(JSON.stringify({code:2004,data:null}),{status:200}):envelope({item:[]});});
  await assert.rejects(scoped.query(path,q),/permission refused/);await assert.rejects(scoped.query(path,q),/permission stopped/);
  await scoped.query('/api/a-share/calendar/trading-days',{});assert.strictEqual(partial,2);
  const limited=client(async()=>envelope({item:[]}),fakeClock(),{maxRequestsPerDay:1});
  await limited.query(path,q);await assert.rejects(limited.query(path,q),/budget stopped/);
});
QUnit.test('ordinary app client has no invented daily count or minimum interval, and honors provider cooldown',async assert=>{
  const clock=fakeClock();let calls=0,denied=false;
  const c=createHithinkClient({apiKey:fixtureKey,now:clock.now,sleep:clock.sleep,fetchImpl:async()=>{
    calls++;return denied?new Response(JSON.stringify({code:4001,message:'rate_limited',data:null}),{status:429}):envelope({item:[]});
  }});
  const path='/api/meta/tickers/search',query={q:'600519.SH'},at=clock.now();
  for(let i=0;i<125;i++)await c.query(path,query);
  assert.strictEqual(calls,125);assert.strictEqual(clock.now(),at,'no assumed provider interval');
  denied=true;await assert.rejects(c.query(path,query),/rate limited/);
  await assert.rejects(c.query(path,query),/cooldown/);assert.strictEqual(calls,126);
  clock.advance(1000);denied=false;await c.query(path,query);assert.strictEqual(calls,127);
});
QUnit.test('invalid, null and overlarge response are refused, proper null values preserved',async assert=>{
  const path='/api/meta/tickers/search',q={q:'x'};
  await assert.rejects(client(async()=>new Response('invalid')).query(path,q),/invalid response JSON/);
  await assert.rejects(client(async()=>envelope(null)).query(path,q),/missing provider data/);
  await assert.rejects(client(async()=>new Response(JSON.stringify({code:3002,data:null}),{status:200})).query(path,q),/provider refused/);
  await assert.rejects(client(async()=>new Response('x'.repeat(2048)),fakeClock(),{maxJsonBytes:1024}).query(path,q),/response too large/);
  const r=await client(async()=>envelope({item:[{x:null,y:0}]})).query(path,q);
  assert.deepEqual(r.data.item,[{x:null,y:0}]);
});
QUnit.test('three signed dump routes: secret stays server-side; verified private Parquet framing, no overwrite or redirect',async assert=>{
  const root=await mkdtemp(join(tmpdir(),'ths-dump-fixture-'));
  const clock=fakeClock();let calls=0;
  try{
    const dumps=listHithinkContracts().filter(e=>e.access==='public-dump');
    for(let i=0;i<dumps.length;i++){
      const out=join(root,'f'+i+'.parquet');
      const c=client(async(url,options)=>{
        calls++;
        if(url.hostname==='fuyao.aicubes.cn'){
          assert.strictEqual(options.headers['X-api-key'],fixtureKey);
          return envelope({presigned_url:'https://bucket.s3.us-east-1.amazonaws.com/f.parquet?X-Amz-Signature=synthetic-private',presigned_url_expires_at:new Date(clock.now()+60000).toISOString()});
        }
        assert.notOk(options.headers);assert.strictEqual(options.redirect,'error');
        return new Response(Buffer.from('PAR1testpayloadPAR1'));
      },clock);
      assert.throws(()=>c.query(dumps[i].path,{}),/never return signed URL/);
      const r=await c.downloadDump(dumps[i].path,out);
      assert.notOk(JSON.stringify(r).includes('Signature'));assert.strictEqual((await readFile(out)).toString(),'PAR1testpayloadPAR1');
      await assert.rejects(c.downloadDump(dumps[i].path,out),/already exists/);
    }
    assert.strictEqual(calls,6);
    const bad=client(async()=>envelope({presigned_url:'https://127.0.0.1/f?X-Amz-Signature=secret',presigned_url_expires_at:new Date(clock.now()+60000).toISOString()}),clock);
    await assert.rejects(bad.downloadDump(dumps[0].path,join(root,'bad.parquet')),/invalid or expired/);
    const refused=client(async(url)=>url.hostname==='fuyao.aicubes.cn'?envelope({presigned_url:'https://bucket.s3.amazonaws.com/f?X-Amz-Signature=secret',presigned_url_expires_at:new Date(clock.now()+60000).toISOString()}):new Response('secret',{status:403}),clock);
    await assert.rejects(refused.downloadDump(dumps[0].path,join(root,'rejected.parquet')),/download refused/);
  }finally{await rm(root,{recursive:true,force:true});}
});
QUnit.test('spot identity, source timestamp, missing and zero; never authorize existing voice',assert=>{
  const path='/api/a-share/prices/snapshot';
  const metadata=[{thscode:'600519.SH',code:'sh600519',asset_type:'a-share',name:'Fixture',currency:'CNY'}];
  const r=result(path,{thscodes:'600519.SH,000001.SZ'},{timestamp:tm(dates[2],'10:00:00'),item:[{thscode:'600519.SH',last_price:10,prev_price:10,price_change:0,price_change_ratio_pct:0,volume:0,turnover:null}]});
  const v=normalizeHithinkPriceSnapshot(r,metadata);
  assert.strictEqual(v.rows[0].changePercent,0);assert.strictEqual(v.rows[0].volume,0);assert.strictEqual(v.rows[0].volumeUnit,'share');
  assert.strictEqual(v.rows[0].amount,null);assert.strictEqual(v.rows[0].quoteTime,null);assert.notOk(v.rows[0].voiceEligible);assert.notOk(v.universeComplete);
  assert.deepEqual(v.missing,['000001.SZ']);assert.deepEqual(normalizeHithinkPriceSnapshot(r,[]).rows,[]);
  assert.throws(()=>normalizeHithinkPriceSnapshot({...r,data:{...r.data,item:[{thscode:'000001.SH'}]}},metadata),/未请求/);
});
QUnit.test('grouped historical bars preserve valid empty vs missing, closed cutoff & exact market identity',assert=>{
  const query={thscodes:'600519.SH,000001.SZ,000002.SZ',interval:'1d',adjust:'none',start:tm(dates[0]),end:tm(dates[3])};
  const data={interval:'1d',adjust:'none',item:[{thscode:'600519.SH',timestamp:tm(dates[3]),item:[bar(dates[0],10,11),bar(dates[1],11,12),bar(dates[2],12,13),bar(dates[3],13,14)]},{thscode:'000001.SZ',timestamp:null,item:[]}]};
  const h=normalizeHithinkHistory(result(historyPath,query,data),{closedThrough:dates[2],verifiedTradingDays:dates});
  assert.strictEqual(h.groups[0].items.length,3);assert.strictEqual(h.groups[0].future,1);assert.strictEqual(h.groups[0].items[0].volumeUnit,'share');
  assert.strictEqual(h.groups[1].status,'empty');assert.strictEqual(h.groups[2].status,'missing');assert.notOk(h.mixedSourcesAllowed);
  assert.throws(()=>normalizeHithinkHistory(result(historyPath,query,{...data,adjust:'forward'})),/复权/);
  assert.throws(()=>normalizeHithinkHistory(result(historyPath,query,{...data,item:[{...data.item[0],item:[bar(dates[0],10,11),bar(dates[0],10,11)]}]})),/重复/);
});
QUnit.test('calendar cannot replace future schedule, pool preserves missing fields and pagination, 龙虎榜 percent units',assert=>{
  const cal=result('/api/a-share/calendar/trading-days',{}, {timestamp:tm(dates[2]),item:dates.slice(0,3).map(d=>({date:d.replace(/-/g,''),date_ms:tm(d)}))});
  const c=normalizeHithinkCalendar(cal,dates);assert.notOk(c.futureCoverage);assert.notOk(c.replaceCalendar);assert.deepEqual(c.missingKnown,[]);
  const r=result('/api/a-share/special-data/limit-up-pool',{date_ms:String(tm(dates[2])),page:'1',size:'50'}, {timestamp:tm(dates[2]),pagination:{total:2,pages:2,page:1,size:50},item:[{thscode:'600519.SH',last_price:11,price_change_ratio_pct:10,continue_day_cnt:2,limit_up_time:'09:31',limit_up_reason:'fixture',seal_money:0}]});
  const p=normalizeHithinkPool(r);assert.notOk(p.complete);assert.notOk(p.replaceWholePool);assert.strictEqual(p.items[0].firstLimitTime,null);assert.strictEqual(p.items[0].limitUpTime,'09:31');assert.strictEqual(p.items[0].amount,null);assert.strictEqual(p.items[0].sealMoney,0);
  const d=normalizeHithinkDragonTiger(result('/api/a-share/special-data/dragon-tiger-list',{date:dates[2]}, {trade_date:dates[2],stock_items:[{thscode:'600519.SH',change:.1,net_rate:.25,limit_reason:'fixture',range_days:3}],hot_money_items:[]}));
  assert.strictEqual(d.rows[0].changePercent,10);assert.strictEqual(d.rows[0].netRatePercent,25);assert.strictEqual(d.rows[0].listingReason,null);assert.strictEqual(d.rows[0].rangeDays,3);
});
QUnit.test('opening observation is never a confirmed match until independently qualified; wrong day, unit, amount, phase and zero denominator refused',assert=>{
  const context=day=>({tradeDate:day,verifiedTradingDays:dates});
  const previous=normalizeHithinkAuctionObservation(auction(dates[1],100),context(dates[1])).items[0];
  const today=normalizeHithinkAuctionObservation(auction(dates[2],250),context(dates[2])).items[0];
  assert.strictEqual(today.providerVolumeRatio,999);assert.strictEqual(today.volumeUnit,null);assert.notOk(today.actualTotalVerified);
  assert.strictEqual(computeHithinkOpeningRatio(today,previous,dates),null);
  const a=qualifyHithinkOpening(today,evidence(dates[2],250)),b=qualifyHithinkOpening(previous,evidence(dates[1],100));
  assert.strictEqual(computeHithinkOpeningRatio(a,b,dates).value,2.5);
  assert.strictEqual(computeHithinkOpeningRatio(a,{...b,volume:0},dates),null);
  assert.strictEqual(computeHithinkOpeningRatio(a,{...b,tradeDate:dates[0]},dates),null);
  assert.strictEqual(qualifyHithinkOpening(today,{...evidence(dates[2],250),volumeUnit:'lot'}),null);
  assert.strictEqual(qualifyHithinkOpening({...today,amount:1},evidence(dates[2],250)),null);
  assert.throws(()=>normalizeHithinkAuctionObservation(auction(dates[2],250,'final','09:30:00'),context(dates[2])),/时刻越界/);
  assert.throws(()=>normalizeHithinkAuctionObservation(auction(dates[2],250),context(dates[1])),/时刻越界/);
  const live=normalizeHithinkAuctionObservation(auction(dates[2],250,'live','09:20:00'),context(dates[2])).items[0];
  assert.strictEqual(qualifyHithinkOpening(live,evidence(dates[2],250)),null);
  assert.strictEqual(normalizeHithinkAuctionObservation(auction(dates[2],0),context(dates[2])).items.length,0);
});
QUnit.test('sticky conflict, bounded opening capture across match boundary and access refusal stops',async assert=>{
  const context={tradeDate:dates[2],verifiedTradingDays:dates},b=createHithinkOpeningBook();
  b.observe(normalizeHithinkAuctionObservation(auction(dates[2],250),context));
  assert.ok(b.qualify(dates[2],'600519.SH',evidence(dates[2],250)));
  b.observe(normalizeHithinkAuctionObservation(auction(dates[2],300,'final','09:26:10'),context));
  b.observe(normalizeHithinkAuctionObservation(auction(dates[2],250,'final','09:26:20'),context));
  assert.ok(b.record(dates[2],'600519.SH').conflict);assert.notOk(b.qualify(dates[2],'600519.SH',evidence(dates[2],250)));
  const clock=fakeClock(tm(dates[2],'09:24:59')),stages=[],delivered=[];
  const cap=await captureHithinkOpening({query:async(path,q)=>{
    stages.push(q.stage);const at=clock.now();clock.advance(50);
    return result(path,q,{timestamp:at+10,auction_phase:q.stage,data_status:'ready',item:[{thscode:'600519.SH',auction_price:10,auction_volume:250,auction_amount:2500}]},at,clock.now());
  }},{...context,thscodes:['600519.SH'],pollMs:1000,maxRequests:3},{...clock,onObservation:obs=>delivered.push([obs.stage,clock.now()])});
  assert.deepEqual(stages,['live','final','final']);assert.deepEqual(delivered.map(x=>x[0]),stages);assert.ok(delivered[1][1]<tm(dates[2],'09:30:00'),'final delivered immediately before cutoff');assert.strictEqual(cap.attempts,3);assert.strictEqual(cap.observations.length,3);assert.notOk(cap.actualTotalsConfirmed);
  let calls=0;
  const refusal=await captureHithinkOpening({query:async()=>{calls++;throw new HithinkError('rate limited',{status:429,code:4001});}},
    {...context,thscodes:['600519.SH'],pollMs:1000,maxRequests:50},clock);
  assert.strictEqual(calls,1);assert.strictEqual(refusal.stopReason,'rate limited');
});
QUnit.test('archive bridge requires actual independent sample, not provider volume ratio or fabricated confirmation',assert=>{
  const day=dates[2],raw=auction(day,250);
  const cap={kind:'hithink-opening-observations-v1',provider:THS_SOURCE,tradeDate:day,verifiedTradingDays:dates,captures:[raw]};
  const doc=archiveQualifiedCapture({capture:cap,evidence:[evidence(day,250)],authorizationRef:'synthetic-fixture'});
  assert.strictEqual(doc.previousTradingDate,dates[1]);
  const early=auction(day,250,'final','09:25:02');
  assert.throws(()=>archiveQualifiedCapture({capture:{...cap,captures:[early]},evidence:[evidence(day,250)],authorizationRef:'synthetic-fixture'}),/09:26/);
  const lateArchive=archiveQualifiedCapture({capture:{...cap,captures:[early,raw]},evidence:[evidence(day,250)],authorizationRef:'synthetic-fixture'});
  assert.strictEqual(lateArchive.records[0].open.capturedAt,new Date(raw.receivedAt).toISOString(),'first consistent observed time at/after existing 09:26 gate, never fabricated');
  assert.strictEqual(doc.records[0].open.volume,250);assert.strictEqual(doc.records[0].close.status,'missing');
  assert.throws(()=>archiveQualifiedCapture({capture:cap,evidence:[evidence(day,249)],authorizationRef:'synthetic-fixture'}),/not independently qualified/);
  assert.throws(()=>archiveQualifiedCapture({capture:{...cap,captures:[raw,auction(day,300,'final','09:26:10')]},evidence:[evidence(day,250)],authorizationRef:'synthetic-fixture'}),/contradictory/);
});
QUnit.test('historical strategy sees only completed data; next open, explicit fees, rejects partial/corporate-action windows',assert=>{
  const query={thscodes:'600519.SH',interval:'1d',adjust:'none',start:tm(dates[0]),end:tm(dates[3])};
  const data={interval:'1d',adjust:'none',item:[{thscode:'600519.SH',timestamp:tm(dates[3]),item:[bar(dates[0],10,11),bar(dates[1],11,12),bar(dates[2],12,13),bar(dates[3],100,100)]}]};
  const actions=result('/api/a-share/corporate-actions/adjustment-factors',{thscode:'600519.SH'},{thscode:'600519.SH',item:[]});
  const history=result(historyPath,query,data),seen=[];
  const config={history,corporateActions:actions,thscode:'600519.SH',verifiedTradingDays:dates,closedThrough:dates[2],initialCapital:1000,feeBps:0,
    signal:completed=>{seen.push(completed.map(r=>r.date));return completed.length===1;}};
  const r=runDailyResearch(config);
  assert.deepEqual(seen,[[dates[0]],dates.slice(0,2),dates.slice(0,3)]);
  assert.deepEqual(r.fills.map(x=>[x.side,x.signalDate,x.date,x.price]),[['buy',dates[0],dates[1],11],['sell',dates[1],dates[2],12]]);
  assert.ok(Math.abs(r.finalValue-(1000/11*12))<1e-8);
  assert.throws(()=>runDailyResearch({...config,corporateActions:{...actions,data:{...actions.data,item:[{ex_date_ms:tm(dates[1])}]}}}),/Corporate-action date/);
  assert.throws(()=>runDailyResearch({...config,corporateActions:{...actions,query:{...actions.query,from:dates[1]}}}),/does not cover/);
  assert.throws(()=>runDailyResearch({...config,history:{...history,data:{...data,item:[{...data.item[0],item:[bar(dates[1],11,12),bar(dates[2],12,13)]}]}}}),/coverage incomplete/);
});
QUnit.test('private outputs stay outside any Git checkout, are exclusive and escape provider content',async assert=>{
  const root=await mkdtemp(join(tmpdir(),'ths-files-'));
  try{
    const out=join(root,'private.json');await writePrivateFile(out,JSON.stringify({fixture:true}));
    assert.deepEqual(await readPrivateJson(out),{fixture:true});
    if(process.platform!=='win32')assert.strictEqual((await stat(out)).mode&0o777,0o600);
    await assert.rejects(writePrivateFile(out,'replacement'),/exists/);
    const inner=join(root,'repo');await mkdir(inner);await mkdir(join(inner,'.git'));
    await assert.rejects(validatePrivateOutput(join(inner,'x.json')),/outside Git/);
    const old=process.env.MARKET_VOICE_CACHE_ROOT;
    try{process.env.MARKET_VOICE_CACHE_ROOT=root;await assert.rejects(validatePrivateOutput(join(root,'cache-output.json')),/shared market cache/);}
    finally{if(old===undefined)delete process.env.MARKET_VOICE_CACHE_ROOT;else process.env.MARKET_VOICE_CACHE_ROOT=old;}
    const report=renderPrivateReport({provider:THS_SOURCE,data:{item:[{name:'<img src=x onerror=alert(1)>',v:null}]}});
    assert.ok(report.includes('&lt;img'));assert.notOk(report.includes('<img src=x'));
  }finally{await rm(root,{recursive:true,force:true});}
});
QUnit.test('verified metadata does not confuse same-code index, derivative night date uses source and never manufactures settled quotes',assert=>{
  const met=normalizeHithinkMetadata(result('/api/meta/tickers/search',{q:'000001'}, {item:[
    {thscode:'000001.SZ',ticker:'000001',asset_type:'a-share',name:'fixture stock',list_date:'2000-01-01'},
    {thscode:'000001.SH',ticker:'000001',asset_type:'a-share-index',name:'fixture index'},
    {thscode:'CU.L8',ticker:'CU.L8',asset_type:'futures',name:'fixture contract'}]}));
  assert.strictEqual(met.items[0].code,'sz000001');assert.strictEqual(met.items[1].code,null);assert.strictEqual(met.items[2].code,null);
  const q={thscode:'CU.L8',session:'intraday',trade_date:'0'};
  const d=result('/api/futures/prices/intraday',q,{thscode:'CU.L8',date:dates[2],session:'intraday',timestamp:tm(dates[1],'21:01:00'),
    item:[{timestamp:tm(dates[1],'21:00:00'),price:100,volume:0,turnover:null},{timestamp:tm(dates[1],'21:01:00'),price:101,volume:3,turnover:300}]});
  const v=normalizeHithinkDerivativeIntraday(d,{expectedTradeDate:dates[2]});
  assert.strictEqual(v.items[0].tradeDate,dates[2]);assert.strictEqual(v.items[0].volume,0);assert.strictEqual(v.items[0].volumeUnit,null);
  assert.strictEqual(v.items[0].openInterest,null);assert.strictEqual(v.items[0].prevSettlement,null);assert.notOk(v.voiceEligible);
  assert.throws(()=>normalizeHithinkDerivativeIntraday(d,{expectedTradeDate:dates[1]}),/交易日/);
  const s=normalizeHithinkDerivativeSchedule(result('/api/futures/calendar/session-timeline',{thscode:'CU.L8'}, {thscode:'CU.L8',trade_date:dates[2],timezone:'Asia/Shanghai',
    trade_stages:[{trade_period:'night',trade_ranges:[{begin_time:tm(dates[1],'21:00:00'),end_time:tm(dates[1],'23:00:00')}]}],exchange_sessions:[]}));
  assert.notOk(s.replacementEligible);assert.strictEqual(s.raw.trade_date,dates[2]);
});
QUnit.test('whole closed daily migration gate requires exact coverage, adjustment, unit and explicit tolerances; no stitching or live quote',assert=>{
  const ds=dates.slice(0,3),query={thscodes:'600519.SH',interval:'1d',adjust:'forward',start:tm(ds[0]),end:tm(ds[2])};
  const n=normalizeHithinkHistory(result(historyPath,query,{interval:'1d',adjust:'forward',item:[{thscode:'600519.SH',timestamp:tm(ds[2]),item:ds.map((d,i)=>bar(d,10+i,11+i))}]}),
    {closedThrough:ds[2],verifiedTradingDays:dates});
  const legacy={thscode:'600519.SH',adjust:'forward',items:n.groups[0].items.map(r=>({...r,volume:r.volume/100}))};
  const c={thscode:'600519.SH',legacy,requiredDates:ds,legacyVolumeUnit:'lot',priceTolerance:0,volumeShareTolerance:0};
  const good=evaluateHithinkDailyReplacement(n,c);
  assert.ok(good.eligible);assert.strictEqual(good.items[0].volume,10);assert.notOk(good.appendLiveQuote);
  assert.notOk(evaluateHithinkDailyReplacement(n,{...c,legacy:{...legacy,adjust:'none'}}).eligible);
  assert.notOk(evaluateHithinkDailyReplacement(n,{...c,legacyVolumeUnit:'share'}).eligible);
  assert.notOk(evaluateHithinkDailyReplacement(n,{...c,legacy:{...legacy,items:legacy.items.slice(1)}}).eligible);
  assert.notOk(evaluateHithinkDailyReplacement(n,{...c,priceTolerance:undefined}).eligible);
  assert.notOk(evaluateHithinkDailyReplacement(n,{...c,legacy:{...legacy,items:[{...legacy.items[0],close:99},...legacy.items.slice(1)]}}).eligible);
});
