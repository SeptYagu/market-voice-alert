import { test, expect } from '@playwright/test';
import { setupApiMocks, stubWebSpeech, stubNotification } from './helpers.js';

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
  await expect.poll(()=>requests.length).toBe(2);
  await expect(cell).toHaveText('—');
  arrived=true;
  await page.clock.fastForward(4*60*1000);
  await expect(cell).toHaveText('—');
  expect(requests.sort()).toEqual([dates[1],dates[2]].sort());
  await page.clock.fastForward(61*1000);
  await expect(cell).toHaveText('≈2.50');
  await expect(cell).toHaveAttribute('title',/2027-01-04.*2026-12-31/);
  expect(requests.sort()).toEqual([dates[1],dates[2],dates[2]].sort());
  await page.clock.fastForward(60*1000);
  await expect(cell).toHaveText('≈2.50');
  expect(requests.length).toBe(3);
});
