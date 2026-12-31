import { parseTencentOpeningAuctionObservation, createOpeningAuctionQuoteBook } from '../src/js/services/openingAuctionQuote.js';
import { createViewedTencentAuctionBook, openingRatioDisplay } from '../src/js/services/auctionRatio.js';
import { parseTencent } from '../src/js/parser.js';
import { createMonitorController } from '../src/js/controllers/monitorController.js';

const day='2027-01-04',prior='2026-12-31',dates=['2026-12-30',prior,day,'2027-01-05'],code='sh600519';
const fields=(stamp,price,open,volume,amount)=>{
  const f=Array(90).fill('');
  [f[1],f[2],f[3],f[4],f[5],f[6],f[30],f[35],f[36]]=['Fixture','600519',String(price),'10',String(open),String(volume),
    stamp,String(price)+'/'+volume+'/'+amount,String(volume)];
  return f;
};
const quote=(f,c=code)=>parseTencent('v_'+c+'="'+f.join('~')+'";',{readOpeningAuction:true})[0];
const previous=(book,c=code,volume=100)=>book.observe({code:c,source:'tencent-5day',items:[{time:Date.parse(prior+'T09:30:00Z')/1000,volume}]},prior);
const time=hhmmss=>new Date(day+'T'+hhmmss+'+08:00');

QUnit.module('Opening-time Tencent quote candidate, isolated pending real market validation',()=>{
  QUnit.test('phase, date, stock type, source field coherence and share/lot gate',t=>{
    const f=fields('20270104092502',11.2,11.2,250,280000);
    const final=parseTencentOpeningAuctionObservation(code,f);
    t.equal(final.phase,'final-window');t.equal(final.volume,250);t.equal(final.unit,'lot');
    t.notOk(parseTencent('v_'+code+'="'+f.join('~')+'";')[0].openingAuction,'normal server parser never publicly exports observation');
    t.notOk(parseTencent('v_'+code+'="'+f.join('~')+'";',{openingCodes:new Set(['sh600000'])})[0].openingAuction,'non-watch quote not parsed for auction use');
    t.notOk(parseTencentOpeningAuctionObservation(code,fields('20270104093000',11.2,11.2,250,280000)));
    t.notOk(parseTencentOpeningAuctionObservation(code,fields('20270230092501',11.2,11.2,250,280000)));
    t.notOk(parseTencentOpeningAuctionObservation(code,fields('20270104092502',11.2,11.1,250,280000)));
    t.notOk(parseTencentOpeningAuctionObservation(code,fields('20270104092502',11.2,11.2,250,2800)),'wrong unit');
    t.notOk(parseTencentOpeningAuctionObservation(code,fields('20270104092502',11.2,11.2,0,0)),'unknown zero not fabricated');
    const star=fields('20270104092502',100,100,55253,5525300);star[2]='688981';
    t.equal(parseTencentOpeningAuctionObservation('sh688981',star).unit,'share');
    const bse=fields('20270104092502',103.87,103.87,5,51935);bse[2]='920982';
    t.equal(parseTencentOpeningAuctionObservation('bj920982',bse).unit,'lot');
    const virt=fields('20270104092001',10,0,0,0);
    [virt[9],virt[10],virt[19],virt[20]]=['11.2','250','11.2','250'];
    const v=parseTencentOpeningAuctionObservation(code,virt);
    t.equal(v.phase,'indicative');t.equal(v.volume,250,'never add buy and sell matching quantity');
    virt[2]='688981';t.notOk(parseTencentOpeningAuctionObservation('sh688981',virt),'STAR orderbook unit not yet established');
    virt[2]='920982';t.notOk(parseTencentOpeningAuctionObservation('bj920982',virt),'BSE virtual source mapping not yet established');
    virt[2]='600519';
    virt[20]='249';t.notOk(parseTencentOpeningAuctionObservation(code,virt),'unequal bid/ask is not virtual matching evidence');
  });
  QUnit.test('one-lot and odd-lot turnover conserves integer shares times one price, within reported currency quantum only',t=>{
    for(const value of [10,1990,1001.01]) {
      t.strictEqual(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,1,value)),null,'reject incompatible amount '+value);
    }
    const exact=parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,1,1000));
    t.equal(exact.volume,1);
    t.ok(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,1,999)),'one whole-yuan reporting quantum allowed');
    t.ok(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,1,'1000.01')),'one cent reporting quantum allowed');
    t.strictEqual(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,1,'1000.99')),null,'cent-reported gross amount is not rounded by one yuan');
    t.strictEqual(parseTencentOpeningAuctionObservation(code,fields('20270104092502',0.01,0.01,1,'0.01')),null,'small-price share/lot mismatch rejected');
    t.equal(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,0.01,10)).volume,0.01,'one-share odd lot kept without guessing');
    t.strictEqual(parseTencentOpeningAuctionObservation(code,fields('20270104092502',10,10,0.001,1)),null,'fractional underlying shares rejected');
    const huge=fields('20270104092502',100000,100000,1e12,10000000000000000000);
    t.strictEqual(parseTencentOpeningAuctionObservation(code,huge),null,'unsafe cent product fails closed');
  });
  QUnit.test('contradictory final-window snapshots fail closed for both dates, even out of order or repeated later',t=>{
    const viewed=createViewedTencentAuctionBook(),book=createOpeningAuctionQuoteBook();
    previous(viewed);viewed.observe({code,source:'tencent-5day',items:[{time:Date.parse(day+'T09:30:00Z')/1000,volume:250}]},day);
    const snapshot=(stamp,volume)=>quote(fields(stamp,10,10,volume,volume*1000));
    t.true(book.observe(snapshot('20270104092502',250),time('09:25:03'),dates,true));
    t.equal(book.lookupFor(day,dates,true,viewed,time('09:25:04'))(code).value,2.5);
    t.false(book.observe(snapshot('20270104092504',250),time('09:25:05'),dates,true),'equal repeat not a conflict');
    t.equal(book.lookupFor(day,dates,true,viewed,time('09:25:05'))(code).sourceTime,'09:25:02','earliest receipt retained');
    t.true(book.observe(snapshot('20270104092501',300),time('09:25:06'),dates,true),'conflicting out-of-order observation is suppressed, not ignored');
    t.strictEqual(book.lookupFor(day,dates,true,viewed,time('09:25:06'))(code),null);
    t.true(book.blocksReference(code,day,dates,true));
    t.false(book.observe(snapshot('20270104092509',200),time('09:25:10'),dates,true),'untrusted new quote cannot heal conflict');
    t.false(book.observe(snapshot('20270104092511',250),time('09:25:12'),dates,true),'repeat of first cannot heal conflict');
    t.true(book.observe(snapshot('20270105092503',400),new Date('2027-01-05T01:25:04Z'),dates,true));
    t.strictEqual(book.lookupFor(dates[3],dates,true,viewed,new Date('2027-01-05T01:25:05Z'))(code),null,'conflicting preceding day is not a denominator');
    t.true(book.blocksReference(code,dates[3],dates,true));
    t.false(book.blocksReference(code,prior,dates,true),'unrelated historical day not blocked');
    const sameTimestamp=createOpeningAuctionQuoteBook();
    t.true(sameTimestamp.observe(snapshot('20270104092502',250),time('09:25:03'),dates,true));
    t.true(sameTimestamp.observe(snapshot('20270104092502',300),time('09:25:04'),dates,true));
    t.true(sameTimestamp.blocksReference(code,day,dates,true),'same timestamp contradiction also suppresses');
    const priceConflict=createOpeningAuctionQuoteBook();
    t.true(priceConflict.observe(snapshot('20270104092502',250),time('09:25:03'),dates,true));
    t.true(priceConflict.observe(quote(fields('20270104092504',11,11,250,275000)),time('09:25:05'),dates,true),'same volume but two different opening prices are contradictory');
    t.true(priceConflict.blocksReference(code,day,dates,true));
  });
  QUnit.test('local quote capture: current virtual then final before 09:30, no yesterday/stale/future/late or duplicate overwrite',t=>{
    const viewed=createViewedTencentAuctionBook(),book=createOpeningAuctionQuoteBook();
    previous(viewed);
    const virt=fields('20270104092001',10,0,0,0);[virt[9],virt[10],virt[19],virt[20]]=['10','150','10','150'];
    t.false(book.observe(quote(virt),time('09:20:05'),dates,false));
    t.true(book.observe(quote(virt),time('09:20:05'),dates,true));
    let lookup=book.lookupFor(day,dates,true,viewed,time('09:20:05'))(code);
    t.equal(openingRatioDisplay(lookup).text,'虚≈1.50');t.strictEqual(book.lookupFor(day,dates,true,viewed,time('09:25:00'))(code),null);
    t.strictEqual(book.lookupFor(day,dates,true,viewed,time('09:21:10'))(code),null,'old virtual not realtime');
    const f=fields('20270104092502',11.2,11.2,250,280000);
    t.false(book.observe(quote(f),time('09:24:59'),dates,true),'future quote rejected');
    t.false(book.observe(quote(fields('20261231092502',11.2,11.2,250,280000)),time('09:25:03'),dates,true),'last-day quote rejected');
    t.true(book.observe(quote(f),time('09:25:05'),dates,true));
    lookup=book.lookupFor(day,dates,true,viewed,time('09:25:05'))(code);
    t.equal(openingRatioDisplay(lookup).text,'≈2.50');t.true(openingRatioDisplay(lookup).title.includes('09:25:02'));
    t.false(book.observe(quote(f),time('09:25:06'),dates,true),'duplicate does not rewrite');
    t.false(book.observe(quote(fields('20270104093001',11.2,11.2,2000,2240000)),time('09:30:03'),dates,true),'day-cumulative after continuous open ignored');
    t.false(book.observe(quote(fields('20270104092503',11.2,11.2,300,336000)),time('09:30:03'),dates,true),'late receipt cannot count as timely');
    t.equal(book.lookupFor(day,dates,true,viewed,time('12:00:00'))(code).value,2.5,'retain actually received earlier observation');
    t.strictEqual(book.lookupFor(day,dates,false,viewed,time('09:25:05'))(code),null);
  });
  QUnit.test('explicit Tencent denial stops newly added auction-only polling for this session without touching normal refresh',async t=>{
    const state={watchList:['sh600519'],subscribed:new Set(),quotes:new Map(),limitUp:{items:[]},expandedCodes:new Set(),
      refreshInterval:10000,autoRefreshEnabled:true,autoRefreshPausedBySchedule:true,failedCodes:[]};
    let clock=time('09:15:00'),timer,attempts=0,normal=0;const notices=[];
    const ctrl=createMonitorController({getState:()=>state,clock:()=>clock,fetchQuotes:async()=>{normal++;return {quotes:[]};},
      selectScheduledRequest:codes=>({codes,openingOnly:true}),
      fetchOpeningQuotes:async()=>{attempts++;throw new Error('HTTP 429');},
      onOpeningQuotes:(q,denial)=>{if(denial)notices.push(denial);},
      timers:{setInterval:fn=>{timer=fn;return 1;},clearInterval:()=>{}},storage:{}});
    ctrl.applySchedule(false,true,{openingOnly:true});await Promise.resolve();await Promise.resolve();
    t.equal(attempts,1);t.deepEqual(notices,['429']);t.true(state.autoRefreshPausedBySchedule,'original quote and chart refresh remain paused');
    await timer();await timer();t.equal(attempts,1,'same day refusal does not trigger retries');
    await ctrl.refresh();t.equal(normal,1,'normal explicitly requested quote path remains unchanged');
    clock=new Date('2027-01-05T01:15:00Z');await timer();t.equal(attempts,2,'new trading day is a new bounded observation');
    ctrl.stop();
  });
  QUnit.test('scheduled newly-enabled polling only the selected Tencent observer, not normal quote/alert state',async t=>{
    const state={watchList:['sh600519','hk00005'],subscribed:new Set(),quotes:new Map(),momentum:{items:[{code:'sh600000'}]},
      limitUp:{items:[],expandedCodes:new Set()},expandedCodes:new Set(),refreshInterval:10000,autoRefreshEnabled:true,autoRefreshPausedBySchedule:true,failedCodes:[]};
    const auction=[];let timer,normal=0,observed=0;
    const ctrl=createMonitorController({getState:()=>state,fetchQuotes:async()=>{normal++;return {quotes:[]};},
      selectScheduledRequest:()=>({codes:['sh600519'],openingOnly:true}),
      fetchOpeningQuotes:async c=>{auction.push(c);return [{code:'sh600519'}];},
      onOpeningQuotes:q=>{observed+=q.length;},onQuotes:()=>{throw Error('normal pipeline must not be called');},
      timers:{setInterval:fn=>{timer=fn;return 1;},clearInterval:()=>{}},storage:{}});
    ctrl.applySchedule(false,true,{openingOnly:true});await Promise.resolve();await Promise.resolve();
    t.deepEqual(auction,[['sh600519']]);t.equal(observed,1);t.equal(normal,0);t.equal(state.quotes.size,0);t.true(state.autoRefreshPausedBySchedule,'original normal quote gate unchanged');
    await timer();await Promise.resolve();await Promise.resolve();
    t.deepEqual(auction,[['sh600519'],['sh600519']]);t.equal(normal,0);
    ctrl.stop();
  });
});
