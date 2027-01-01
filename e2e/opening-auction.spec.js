import { test, expect } from '@playwright/test';
import { setupApiMocks, stubWebSpeech, stubNotification } from './helpers.js';

test.beforeEach(async({page})=>{await page.addInitScript(()=>localStorage.setItem('app_settings',JSON.stringify({auctionViewEnabled:true})));});

test('opening auction ratios automatically reuse cache, never substitute quote volume ratio, and local licensed files take precedence',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2025-01-02T08:00:00Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519','sz000858'])));
  const dates=['2024-12-30','2024-12-31','2025-01-02','2025-01-03'];
  await page.route('**/api/cache/calendar/trade-dates**',route=>route.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  const requests=[];
  await page.route('**/api/cache/intraday**',route=>{
    const p=new URL(route.request().url()).searchParams;
    if(p.get('cachedOpeningReference')!=='1')return route.fallback();
    const code=p.get('auctionCode'),date=p.get('auctionDate');
    requests.push([code,date]);
    const available=code==='sh600519';
    return route.fulfill({json:{ok:true,source:'cache',data:{code,source:available?'tencent-5day':'none',
      items:available?[{time:Date.parse(date+'T09:30:00Z')/1000,volume:date===dates[2]?200:100}]:[]}}});
  });
  await page.goto('/');
  const cell=code=>page.locator('tr[data-code="'+code+'"] [data-field="volume"]');
  await expect(cell('sh600519')).toHaveText('≈2.00');
  await expect(cell('sz000858')).toHaveText('—');
  await expect(cell('sh600519')).toHaveAttribute('title',/首分钟.*2025-01-02.*2024-12-31/);
  expect(requests.sort()).toEqual([['sh600519',dates[1]],['sh600519',dates[2]],['sz000858',dates[1]],['sz000858',dates[2]]].sort());
  const fixtures=[dates[1],dates[2]].map((day,i)=>({name:day+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
    schemaVersion:1,kind:'final-auction-archive-v1',privateUseOnly:true,tradeDate:day,previousTradingDate:dates[i],
    records:[{code:'sh600519',open:{status:'reported',time:'09:25:00',volume:i===1?350:100,unit:'lot',
      providerId:'licensed-test',authorizationRef:'fixture',precision:'as-reported',capturedAt:day+'T07:00:00Z',privateAnalysisPermitted:true}}]
  }))}));
  await page.locator('#auction-import-files').setInputFiles(fixtures);
  await expect(page.locator('#auction-data-status')).toContainText('已导入');
  await expect(cell('sh600519')).toHaveText('3.50');
  await expect(cell('sz000858')).toHaveText('—');
});

test('opening reference auto-fills at the 09:31 bounded retry when the first minute was not cached at 09:26',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:26:00Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',route=>route.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  const requests=[];let arrived=false;
  await page.route('**/api/cache/intraday**',route=>{
    const p=new URL(route.request().url()).searchParams;
    if(p.get('cachedOpeningReference')!=='1')return route.fallback();
    const code=p.get('auctionCode'),date=p.get('auctionDate');
    requests.push(date);
    const available=date===dates[1]||arrived;
    return route.fulfill({json:{ok:true,source:'cache',data:{code,source:available?'tencent-5day':'none',
      items:available?[{time:Date.parse(date+'T09:30:00Z')/1000,volume:date===dates[2]?250:100}]:[]}}});
  });
  await page.goto('/');
  const cell=page.locator('tr[data-code="sh600519"] [data-field="volume"]');
  await expect.poll(()=>requests.length).toBe(1);
  await expect(cell).toHaveText('—');
  expect(requests).toEqual([dates[1]]);
  await page.clock.fastForward(4*60*1000);
  await expect.poll(()=>requests.length).toBe(2);
  await expect(cell).toHaveText('—');
  expect(requests.sort()).toEqual([dates[1],dates[2]].sort());
  arrived=true;
  await page.clock.fastForward(61*1000);
  await expect(cell).toHaveText('≈2.50');
  await expect(cell).toHaveAttribute('title',/2027-01-04.*2026-12-31/);
  expect(requests.sort()).toEqual([dates[1],dates[2],dates[2]].sort());
  await page.clock.fastForward(60*1000);
  await expect(cell).toHaveText('≈2.50');
  expect(requests.length).toBe(3);
});

test('main watchlist prewarms yesterday, shows explicitly virtual preview then captures 09:25 quote before 09:30 without changing other quote pipelines',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:14:35Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'],cacheRequests=[],quoteRequests=[];
  await page.route('**/api/cache/calendar/trade-dates**',route=>route.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  await page.route('**/api/cache/intraday**',route=>{
    const query=new URL(route.request().url()).searchParams;
    if(query.get('cachedOpeningReference')!=='1')return route.fallback();
    const code=query.get('auctionCode'),date=query.get('auctionDate');
    cacheRequests.push(date);
    return route.fulfill({json:{ok:true,source:'cache',data:{code,source:date===dates[1]?'tencent-5day':'none',
      items:date===dates[1]?[{time:Date.parse(date+'T09:30:00Z')/1000,volume:100}]:[]}}});
  });
  let phase='closed';
  await page.route('**/api/tencent**',route=>{
    quoteRequests.push([phase,route.request().url()]);
    if(phase==='denied')return route.fulfill({status:429,body:'synthetic explicit provider rate limit'});
    const fields=Array(90).fill('');
    [fields[1],fields[2],fields[3],fields[4],fields[5],fields[6],fields[30],fields[35],fields[36]]=[
      'Fixture','600519','10','10','10','1000','20261231161500','10/1000/1000000','1000'];
    if(phase==='virtual'){
      [fields[5],fields[6],fields[30],fields[35],fields[36]]=['0','0','20270104091501','10/0/0','0'];
      [fields[9],fields[10],fields[19],fields[20]]=['10.2','500','10.2','500'];
    }else if(phase==='final'){
      [fields[3],fields[5],fields[6],fields[30],fields[35],fields[36]]=['11.2','11.2','250','20270104092502','11.2/250/280000','250'];
    }else if(phase==='trading'){
      [fields[3],fields[5],fields[6],fields[30],fields[35],fields[36]]=['11.3','11.2','2000','20270104093005','11.3/2000/2260000','2000'];
    }
    return route.fulfill({body:'v_sh600519="'+fields.join('~')+'";'});
  });
  await page.goto('/');
  const row=page.locator('tr[data-code="sh600519"]'),ratio=row.locator('[data-field="volume"]'),price=row.locator('[data-field="price"]');
  await expect.poll(()=>cacheRequests.length).toBe(1);
  expect(cacheRequests).toEqual([dates[1]]);
  await expect(ratio).toHaveText('—');await expect(price).toHaveText('10.00');
  phase='virtual';await page.clock.fastForward(30*1000);
  await expect(ratio).toHaveText('虚≈5.00');
  await expect(ratio).toHaveAttribute('title',/虚拟匹配量.*非真实成交/);
  await expect(price).toHaveText('10.00');
  await expect(page.locator('#status-bar')).toContainText('行情自动刷新暂停');
  await expect(page.locator('#status-bar')).toContainText('竞价量比观察中');
  phase='final';await page.clock.fastForward(10*60*1000);
  await expect(ratio).toHaveText('≈2.50');
  await expect(ratio).toHaveAttribute('title',/盘前成交快照.*09:25:02.*2027-01-04.*2026-12-31/);
  await expect(price).toHaveText('10.00');
  expect(cacheRequests).toEqual([dates[1]]);
  expect(quoteRequests.filter(([p])=>p==='virtual'||p==='final').every(([,url])=>url.endsWith('q=sh600519'))).toBe(true);
  phase='denied';await page.clock.fastForward(60*1000);
  await expect.poll(()=>quoteRequests.filter(([p])=>p==='denied').length).toBe(1);
  await expect(ratio).toHaveText('≈2.50');
  await page.clock.fastForward(60*1000);
  expect(quoteRequests.filter(([p])=>p==='denied').length).toBe(1);
  await expect(page.locator('#status-bar')).toContainText('竞价专用观察已停止');
  phase='trading';await page.clock.fastForward(3*60*1000);
  await expect(price).toHaveText('11.30');
  await expect(ratio).toHaveText('≈2.50');
});

test('confirmed zero previous trading day blocks all opening ratios even before a current private file exists',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:25:04Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',r=>r.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  await page.route('**/api/cache/intraday**',r=>{
    const q=new URL(r.request().url()).searchParams;
    if(q.get('cachedOpeningReference')!=='1')return r.fallback();
    const available=q.get('auctionDate')===dates[1];
    return r.fulfill({json:{ok:true,source:'cache',data:{code:q.get('auctionCode'),source:available?'tencent-5day':'none',
      items:available?[{time:Date.parse(dates[1]+'T09:30:00Z')/1000,volume:100}]:[]}}});
  });
  await page.route('**/api/tencent**',r=>{
    const f=Array(90).fill('');
    [f[1],f[2],f[3],f[4],f[5],f[6],f[30],f[35],f[36]]=['Fixture','600519','10','10','10','250','20270104092502','10/250/250000','250'];
    return r.fulfill({body:'v_sh600519="'+f.join('~')+'";'});
  });
  await page.goto('/');
  const cell=page.locator('tr[data-code="sh600519"] [data-field="volume"]');
  await expect(cell).toHaveText('≈2.50');
  const zero={schemaVersion:1,kind:'final-auction-archive-v1',privateUseOnly:true,tradeDate:dates[1],previousTradingDate:dates[0],
    records:[{code:'sh600519',open:{status:'no-execution',time:null,volume:0,unit:'lot',providerId:'licensed-test',authorizationRef:'fixture',
      precision:'as-reported',capturedAt:dates[1]+'T07:00:00Z',privateAnalysisPermitted:true}}]};
  const fixture=doc=>({name:doc.tradeDate+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
  await page.locator('#auction-import-files').setInputFiles([fixture(zero)]);
  await expect(cell).toHaveText('—');
  await expect(cell).toHaveAttribute('title',/上一交易日已确认.*0.*无定义/);
  await page.locator('#auction-import-files').setInputFiles([fixture({...zero,tradeDate:dates[2],previousTradingDate:dates[1],records:[]})]);
  await expect(cell).toHaveText('—');
  await expect(cell).toHaveAttribute('title',/上一交易日已确认.*0.*无定义/);
});

test('conflicting self-consistent pre-open totals suppress the ratio; the minute proxy cannot hide them, licensed actual pair can recover',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:25:04Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',r=>r.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  await page.route('**/api/cache/intraday**',r=>{
    const q=new URL(r.request().url()).searchParams;
    if(q.get('cachedOpeningReference')!=='1')return r.fallback();
    const loaded=q.get('auctionDate')===dates[1]?100:200;
    return r.fulfill({json:{ok:true,source:'cache',data:{code:q.get('auctionCode'),source:'tencent-5day',
      items:[{time:Date.parse(q.get('auctionDate')+'T09:30:00Z')/1000,volume:loaded}]}}});
  });
  let volume=250,stamp='20270104092502';
  await page.route('**/api/tencent**',r=>{
    const f=Array(90).fill('');
    [f[1],f[2],f[3],f[4],f[5],f[6],f[30],f[35],f[36]]=['Fixture','600519','10','10','10',String(volume),stamp,'10/'+volume+'/'+volume*1000,String(volume)];
    return r.fulfill({body:'v_sh600519="'+f.join('~')+'";'});
  });
  await page.goto('/');
  const cell=page.locator('tr[data-code="sh600519"] [data-field="volume"]');
  await expect(cell).toHaveText('≈2.50');
  volume=300;stamp='20270104092512';await page.clock.fastForward(12*1000);
  await expect(cell).toHaveText('—');await expect(cell).toHaveAttribute('title',/快照互相矛盾/);
  volume=200;stamp='20270104092522';await page.clock.fastForward(12*1000);
  await expect(cell).toHaveText('—');await expect(cell).toHaveAttribute('title',/不从分钟参考补猜/);
  stamp='20270104093005';await page.clock.fastForward(5*60*1000);
  await expect(cell).toHaveText('—');await expect(cell).toHaveAttribute('title',/快照互相矛盾/);
  const refs=[dates[1],dates[2]].map((day,i)=>({name:day+'.reference.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
    schemaVersion:1,kind:'opening-minute-reference-v1',privateUseOnly:true,tradeDate:day,previousTradingDate:dates[i],
    records:[{code:'sh600519',open:{status:'reference',volume:i===0?100:200,unit:'lot',providerId:'licensed-reference',authorizationRef:'fixture',
      precision:'as-reported',series:'test-minute-series',slot:'09:30-first',capturedAt:day+'T01:30:00Z',privateAnalysisPermitted:true}}]
  }))}));
  await page.locator('#auction-import-files').setInputFiles(refs);
  await expect(cell).toHaveText('—');await expect(cell).toHaveAttribute('title',/快照互相矛盾/);
  const files=[dates[1],dates[2]].map((day,i)=>({name:day+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
    schemaVersion:1,kind:'final-auction-archive-v1',privateUseOnly:true,tradeDate:day,previousTradingDate:dates[i],
    records:[{code:'sh600519',open:{status:'reported',time:'09:25:00',volume:i===0?100:275,unit:'lot',
      providerId:'licensed-test',authorizationRef:'fixture',precision:'as-reported',capturedAt:day+'T01:26:00Z',privateAnalysisPermitted:true}}]
  }))}));
  await page.locator('#auction-import-files').setInputFiles(files);
  await expect(cell).toHaveText('2.75');
  await expect(cell).toHaveAttribute('title',/已确认开盘竞价量比/);
});
