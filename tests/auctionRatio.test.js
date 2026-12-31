import { createOpeningAuctionBook, createViewedTencentAuctionBook, monitorAuctionDate, openingRatioDisplay } from '../src/js/services/auctionRatio.js';
import { createCachedAuctionLoader } from '../src/js/services/cachedAuctionLoader.js';
import { createAuctionDirectory } from '../src/js/services/auctionDirectory.js';
import { fetchTradeCalendar, clearTradeCalendarCache, supportsCachedOpeningReference, hasVerifiedTradeCalendar } from '../src/js/tradeCalendar.js';
import { writeCache, cachePath } from '../server/cacheStore.js';
import { intradayArchiveParts, getCachedOpeningReference } from '../server/intradayService.js';
import { stat } from 'node:fs/promises';
import { createAppServer } from '../server/index.js';
import { request } from 'node:http';

const DAYS=['2024-12-30','2024-12-31','2025-01-02','2025-01-03'];
const prior=DAYS[1], current=DAYS[2], code='sh600519', now=new Date('2025-01-02T08:00:00Z');
const points=(day,volume,source='tencent-minute',symbol=code, time='09:30')=>({code:symbol,source,items:[
  {time:Date.parse(day+'T'+time+':00Z')/1000,volume}
]});
const privateDoc=(day,prev,volume, opts={})=>({
  schemaVersion:1,kind:'final-auction-archive-v1',privateUseOnly:true,tradeDate:day,previousTradingDate:prev,
  records:[{code,open:{status:volume===0?'no-execution':'reported',time:volume===0?null:'09:25:00',
    volume,unit:'lot',providerId:'licensed-fixture',authorizationRef:'test-only',precision:'as-reported',
    capturedAt:day+'T07:30:00Z',privateAnalysisPermitted:true,...opts}}]
});

QUnit.module('Opening-call ratios from licensed files or existing Tencent cache',()=>{
  QUnit.test('verified adjacent exchange day, holiday, and two actual totals', t=>{
    t.equal(monitorAuctionDate(new Date('2025-01-01T08:00Z'),DAYS,true),prior);
    t.equal(monitorAuctionDate(new Date('2025-01-01T08:00Z'),DAYS,false),'2025-01-01');
    const book=createOpeningAuctionBook();
    book.importFiles([privateDoc(prior,DAYS[0],100),privateDoc(current,prior,250)],now);
    t.deepEqual(book.lookupFor(current,DAYS,true)(code),{value:2.5,reference:false,day:current,previousDay:prior});
    t.equal(openingRatioDisplay(book.lookupFor(current,DAYS,true)(code)).text,'2.50');
    t.strictEqual(book.lookupFor(current,[DAYS[0],current],true)(code),null,'calendar mismatch is not guessed');
    const zero=createOpeningAuctionBook();
    zero.importFiles([privateDoc(prior,DAYS[0],0),privateDoc(current,prior,250)],now);
    t.strictEqual(zero.lookupFor(current,DAYS,true)(code),null);
    t.true(zero.blocksReference(code,current));
    const numerator=createOpeningAuctionBook();
    numerator.importFiles([privateDoc(prior,DAYS[0],100),privateDoc(current,prior,0)],now);
    t.equal(numerator.lookupFor(current,DAYS,true)(code).value,0);
    t.throws(()=>book.importFiles([privateDoc(current,prior,251)],now),/冲突/);
    t.equal(book.lookupFor(current,DAYS,true)(code).value,2.5);
    t.throws(()=>createOpeningAuctionBook().importFiles([privateDoc(current,prior,12,{privateAnalysisPermitted:false})],now),/许可/);
    t.throws(()=>createOpeningAuctionBook().importFiles([privateDoc(current,prior,12,{time:'09:24:59'})],now),/最终/);
    const mixed=createOpeningAuctionBook();
    mixed.importFiles([privateDoc(prior,DAYS[0],100),privateDoc(current,prior,250,{unit:'share'})],now);
    t.strictEqual(mixed.lookupFor(current,DAYS,true)(code),null,'no mixed units');
  });
  QUnit.test('verified previous-day zero blocks references even when today has no private file',t=>{
    const book=createOpeningAuctionBook();
    book.importFiles([privateDoc(prior,DAYS[0],0)],now);
    t.strictEqual(book.previousDay(current),null,'no current private date record');
    t.equal(book.referenceBlockReason(code,current,DAYS,true),'previous-zero');
    t.true(book.blocksReference(code,current,DAYS,true));
    t.strictEqual(book.referenceBlockReason(code,current,[DAYS[0],current],true),null,'do not block on a non-predecessor zero');
    book.importFiles([{...privateDoc(current,DAYS[0],1),records:[]}],now);
    t.equal(book.referenceBlockReason(code,current,DAYS,true),'previous-zero','verified preceding exchange day wins over inconsistent private predecessor');
    t.strictEqual(book.lookupFor(current,DAYS,true)(code),null);
    t.equal(openingRatioDisplay({blockedReason:'previous-zero'}).text,'—');
    t.true(openingRatioDisplay({blockedReason:'previous-zero'}).title.includes('已确认'));
    const numerator=createOpeningAuctionBook();
    numerator.importFiles([privateDoc(current,prior,0)],now);
    t.equal(numerator.referenceBlockReason(code,current,DAYS,true),'current-zero');
    t.strictEqual(numerator.lookupFor(current,DAYS,true)(code),null,'missing denominator, not a guessed zero ratio');
    numerator.importFiles([privateDoc(prior,DAYS[0],100)],now);
    t.equal(numerator.lookupFor(current,DAYS,true)(code).value,0,'valid actual positive denominator makes zero numerator a real 0');
    const earlyReference={...privateDoc(current,prior,20),kind:'opening-minute-reference-v1'};
    earlyReference.records[0].open={...earlyReference.records[0].open,status:'reference',series:'fixture',slot:'09:30-first',capturedAt:current+'T09:26:00+08:00'};
    t.throws(()=>createOpeningAuctionBook().importFiles([earlyReference],now),/不完整/,'private minute reference cannot be accepted before its 09:30 time');
  });
  QUnit.test('Tencent-eligible first point only and uncertain reference marked',t=>{
    const book=createViewedTencentAuctionBook();
    t.false(book.observe(points(prior,50,'eastmoney-trends2'),prior),'restricted provider ignored');
    t.false(book.observe(points(prior,50,'tencent-5day',code,'09:25'),prior),'not virtual/other phase');
    t.true(book.observe(points(prior,100,'tencent-5day'),prior));
    t.false(book.observe({...points(current,999),stale:true},current));
    t.true(book.observe(points(current,200),current));
    t.false(book.observe(points(current,200),current),'same point no rerender');
    t.equal(openingRatioDisplay(book.lookupFor(current,DAYS,true)(code)).text,'≈2.00');
    t.strictEqual(book.lookupFor(current,DAYS,false)(code),null);
    t.strictEqual(book.lookupFor(current,[DAYS[0],current],true)(code),null);
    t.strictEqual(book.lookupFor(current,DAYS,true)('sz000001'),null);
  });
  QUnit.test('no additional timer, isolated requests with bounded parallelism and one late retry',async t=>{
    const calls=[];let running=0,max=0,clock=new Date('2025-01-02T01:25:00Z');
    const book=createViewedTencentAuctionBook(), symbols=Array.from({length:25},(_,i)=>'sh600'+String(i).padStart(3,'0'));
    const loader=createCachedAuctionLoader({clock:()=>clock,has:book.has,observe:book.observe,
      fetch:async(c,d)=>{calls.push([c,d]);max=Math.max(max,++running);await Promise.resolve();running--;return points(d,10,'tencent-minute',c);}
    });
    await loader.check(symbols,current,DAYS,true); t.equal(calls.length,20,'prior-day cache prewarms before matching');
    t.true(calls.every(call=>call[1]===prior),'no current-minute request before 09:30');
    clock=new Date('2025-01-02T01:30:00Z');
    await loader.check([...symbols,'sh000001','hk00005'],current,DAYS,true);
    t.equal(calls.length,40); t.equal(max,3);
    await loader.check(symbols,current,DAYS,true);t.equal(calls.length,50);
    await loader.check(symbols,current,DAYS,true);t.equal(calls.length,50,'no reread on every tick');
    let misses=0;
    const miss=createCachedAuctionLoader({clock:()=>clock,has:()=>false,observe:()=>false,fetch:async()=>{misses++;return null;}});
    await miss.check([code],current,DAYS,true);await miss.check([code],current,DAYS,true);t.equal(misses,2);
    clock=new Date('2025-01-02T07:20:00Z');await miss.check([code],current,DAYS,true);await miss.check([code],current,DAYS,true);t.equal(misses,4);
    loader.stop();miss.stop();
  });
  QUnit.test('opening cache arrives after a 09:26 miss; bounded 09:31 refresh resolves ratio across New Year holiday',async t=>{
    const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
    const day=dates[2], previous=dates[1], calls=[];
    let clock=new Date('2027-01-04T01:26:00Z'), arrived=false;
    const book=createViewedTencentAuctionBook();
    const loader=createCachedAuctionLoader({clock:()=>clock,has:book.has,observe:book.observe,fetch:async(c,d)=>{
      calls.push(d);
      return d===previous?points(d,100,'tencent-5day',c):arrived?points(d,250,'tencent-minute',c):null;
    }});
    await loader.check([code],day,dates,true);
    t.deepEqual(calls,[previous]);t.strictEqual(book.lookupFor(day,dates,true)(code),null);
    clock=new Date('2027-01-04T01:30:00Z');
    await loader.check([code],day,dates,true);
    t.deepEqual(calls,[previous,day],'today first minute only at 09:30 or later');
    arrived=true;
    await loader.check([code],day,dates,true);
    t.equal(calls.length,2,'do not repeatedly reread before the opening-boundary retry');
    clock=new Date('2027-01-04T01:31:00Z');
    await loader.check([code],day,dates,true);
    t.deepEqual(calls,[previous,day,day],'only the missing day is retried');
    t.equal(openingRatioDisplay(book.lookupFor(day,dates,true)(code)).text,'≈2.50');
    clock=new Date('2027-01-04T07:20:00Z');
    await loader.check([code],day,dates,true);t.equal(calls.length,3,'resolved data is never reread at late retry');
    loader.stop();
    let misses=0;const miss=createCachedAuctionLoader({clock:()=>clock,has:()=>false,observe:()=>false,fetch:async()=>{misses++;return null;}});
    for(const [time,expected] of [['01:14:50',1],['01:26:00',2],['01:30:00',3],['01:31:00',4],['02:30:00',4],['07:20:00',6],['08:00:00',6]]){
      clock=new Date('2027-01-04T'+time+'Z'); await miss.check([code],day,dates,true);await miss.check([code],day,dates,true);
      t.equal(misses,expected,'bounded unresolved attempts at '+time);
    }
    miss.stop();
  });
  QUnit.test('selected private folder automatically reads today and explicit prior only',async t=>{
    const book=createOpeningAuctionBook(), opened=[];
    const docs=new Map([[current+'.json',privateDoc(current,prior,250)],[prior+'.json',privateDoc(prior,DAYS[0],100)]]);
    let granted=false;
    const handle={queryPermission:async()=>granted?'granted':'denied',requestPermission:async()=>{granted=true;return 'granted';},
      getFileHandle:async name=>{opened.push(name);if(!docs.has(name))throw Object.assign(new Error('missing'),{name:'NotFoundError'});
        const content=JSON.stringify(docs.get(name));return {getFile:async()=>({size:content.length,lastModified:1,text:async()=>content})};}};
    const reader=createAuctionDirectory(book,{clock:()=>now,loadHandle:async()=>handle,saveHandle:async()=>{}});
    t.false(await reader.poll(current));t.equal(opened.length,0);
    await reader.attach();
    t.true(await reader.poll(current,{force:true}));
    t.deepEqual(opened,[current+'.json',current+'.reference.json',prior+'.json',prior+'.reference.json']);
    t.equal(book.lookupFor(current,DAYS,true)(code).value,2.5);
    t.false(await reader.poll(current));t.equal(opened.length,4);
    await reader.clear();t.strictEqual(book.lookupFor(current,DAYS,true)(code),null);
  });
  QUnit.test('selected directory reads a verified predecessor even when today is absent, without waiting for throttle',async t=>{
    const book=createOpeningAuctionBook(),opened=[];
    const handle={queryPermission:async()=>'granted',
      getFileHandle:async name=>{opened.push(name);if(name!==prior+'.json')throw Object.assign(new Error('missing'),{name:'NotFoundError'});
        const content=JSON.stringify(privateDoc(prior,DAYS[0],0));
        return {getFile:async()=>({size:content.length,lastModified:1,text:async()=>content})};}};
    const reader=createAuctionDirectory(book,{clock:()=>now,loadHandle:async()=>handle});
    t.false(await reader.poll(current),'no current file and no known prior: do not invent predecessor');
    t.deepEqual(opened,[current+'.json',current+'.reference.json']);
    t.true(await reader.poll(current,{previousTradingDay:prior}),'verified predecessor now available; bypass stale throttle');
    t.deepEqual(opened,[current+'.json',current+'.reference.json',current+'.json',current+'.reference.json',prior+'.json',prior+'.reference.json']);
    t.strictEqual(book.previousDay(current),null);
    t.equal(book.referenceBlockReason(code,current,DAYS,true),'previous-zero');
    t.false(await reader.poll(current,{previousTradingDay:prior}),'unchanged verified pair throttled');
  });
  QUnit.test('cache-only real service and HTTP path do not write/touch existing snapshots or read other sources',async t=>{
    const c='sh600171', other='sh600172', sourceDate='2024-12-31', dateKey='20241231';
    const parts=intradayArchiveParts(c,dateKey);
    await writeCache(parts,{generatedAt:Date.parse(sourceDate+'T02:00:00Z'),data:points(sourceDate,123,'tencent-5day',c)},{skipPrune:true});
    await writeCache(intradayArchiveParts(other,dateKey),{generatedAt:Date.parse(sourceDate+'T02:00:00Z'),data:points(sourceDate,99,'eastmoney-trends2',other)},{skipPrune:true});
    const before=await stat(cachePath(...parts));
    const got=await getCachedOpeningReference({code:c,date:sourceDate,now});
    t.equal(got.data.items[0].volume,123);t.deepEqual(Object.keys(got.data.items[0]).sort(),['time','volume']);
    t.deepEqual((await getCachedOpeningReference({code:other,date:sourceDate,now})).data.items,[]);
    const server=createAppServer();
    try {
      await new Promise(done=>server.listen(0,'127.0.0.1',done));
      const get=path=>new Promise((resolve,reject)=>{const req=request({host:'127.0.0.1',port:server.address().port,path},res=>{let body='';res.on('data',d=>{body+=d;});res.on('end',()=>resolve({status:res.statusCode,json:JSON.parse(body)}));});req.on('error',reject);req.end();});
      const response=await get('/api/cache/intraday?cachedOpeningReference=1&auctionCode='+c+'&auctionDate='+sourceDate);
      t.equal(response.status,200);t.equal(response.json.data.items[0].volume,123);
      const absent=await get('/api/cache/intraday?cachedOpeningReference=1&auctionCode=sh600173&auctionDate='+sourceDate);
      t.deepEqual(absent.json.data.items,[]);t.equal(absent.status,200);
      t.equal((await get('/api/cache/intraday?cachedOpeningReference=1&auctionCode=sh600171&auctionDate=2024-02-30')).status,400);
      const after=await stat(cachePath(...parts));t.equal(after.mtimeMs,before.mtimeMs);t.equal(after.size,before.size);
    }finally{await new Promise(done=>server.close(done));}
  });
  QUnit.test('old calendar backend cannot enable cache-only requests',async t=>{
    const original=globalThis.fetch;
    try{
      clearTradeCalendarCache();
      globalThis.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{dates:DAYS}})});
      await fetchTradeCalendar();t.true(hasVerifiedTradeCalendar());t.false(supportsCachedOpeningReference());
      clearTradeCalendarCache();
      globalThis.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{dates:DAYS,cachedOpeningReference:true}})});
      await fetchTradeCalendar();t.true(supportsCachedOpeningReference());
      clearTradeCalendarCache();
      globalThis.fetch=async()=>({ok:true,json:async()=>({ok:true,stale:true,data:{dates:DAYS,cachedOpeningReference:true}})});
      await fetchTradeCalendar();t.false(hasVerifiedTradeCalendar(),'stale calendar never establishes the predecessor');
    }finally{globalThis.fetch=original;clearTradeCalendarCache();}
  });
});
