import { test, expect } from '@playwright/test';
import { setupApiMocks, stubWebSpeech, stubNotification } from './helpers.js';
import { listHithinkContracts, THS_SOURCE } from '../server/hithink/client.js';

test('anonymous production monitor retains ordinary public volume ratio and sends no private THS requests',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:26:00Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  await page.route('**/api/cache/calendar/trade-dates**',r=>r.fulfill({json:{ok:true,data:{dates:['2026-12-30','2026-12-31','2027-01-04','2027-01-05'],cachedOpeningReference:true}}}));
  let privateCalls=0;
  await page.route('**/api/hithink/**',r=>{privateCalls++;return r.fulfill({json:{enabled:false,authenticated:false}});});
  await page.goto('/');
  await expect(page.locator('.watch-table thead [data-field="volume"]')).toHaveText('量比');
  await expect(page.locator('tr[data-code="sh600519"] [data-field="volume"]')).toHaveAttribute('data-label','量比');
  await page.clock.fastForward(60*1000);
  expect(privateCalls).toBe(0);
  await page.getByRole('link',{name:'同花顺',exact:true}).click();
  await expect(page.locator('#ths-private-status')).toContainText('未配置');
  expect(privateCalls).toBe(1); // disabled page status only
  await page.getByRole('link',{name:'监控',exact:true}).click();
  await expect(page.locator('.watch-table thead [data-field="volume"]')).toHaveText('量比');
});

test('private owner page authenticates, explicitly queries real app data interface and fills existing pre-open ratio without public leakage',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:26:00Z')});
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519'])));
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',r=>r.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  let auth=false,queries=0,openingCalls=0,tokenWasBody=false;const source=THS_SOURCE;
  const syntheticToken='synthetic-owner-token-never-real-012345678901234567890123456789012345';
  await page.route('**/api/hithink/**',r=>{
    const path=new URL(r.request().url()).pathname;
    if(path.endsWith('/status'))return r.fulfill({json:{enabled:true,authenticated:auth,limits:{minIntervalMs:10000}}});
    if(path.endsWith('/login')){tokenWasBody=r.request().postDataJSON().token===syntheticToken;auth=tokenWasBody;return r.fulfill({json:{ok:auth,authenticated:auth}});}
    if(path.endsWith('/logout')){auth=false;return r.fulfill({json:{ok:true,authenticated:false}});}
    if(!auth)return r.fulfill({status:401,json:{ok:false,error:'private access required'}});
    if(path.endsWith('/catalog'))return r.fulfill({json:{ok:true,endpoints:listHithinkContracts()}});
    if(path.endsWith('/query')){
      queries++;
      return r.fulfill({json:{ok:true,result:{provider:source,endpoint:r.request().postDataJSON().endpoint,
        query:r.request().postDataJSON().params,receivedAt:Date.parse('2027-01-04T01:26:00Z'),
        data:{timestamp:Date.parse('2027-01-04T01:26:00Z'),item:[{thscode:'600519.SH',name:'SYNTHETIC-THS',last_price:10.1}]}}}});
    }
    if(path.endsWith('/opening')){
      openingCalls++;expect(r.request().postDataJSON().codes).toEqual(['sh600519']);
      return r.fulfill({json:{ok:true,result:{tradeDate:dates[2],previousDay:dates[1],state:'final',items:[{
        code:'sh600519',day:dates[2],previousDay:dates[1],phase:'hithink-final-reference',value:2.5,providerVolumeRatio:999,
        reportedVolume:250,reportedAmount:2500,reportedPrice:10,receivedAt:Date.parse('2027-01-04T01:26:00Z'),reference:true,provider:source
      }]}}});
    }
    return r.fulfill({status:404,json:{ok:false}});
  });
  await page.goto('/');
  await expect(page.locator('.watch-table thead [data-field="volume"]')).toHaveText('量比');
  expect(openingCalls).toBe(0);
  await page.getByRole('link',{name:'同花顺',exact:true}).click();
  await expect(page.locator('#ths-private-token')).toBeVisible();
  await page.locator('#ths-private-token').fill(syntheticToken);
  await page.getByRole('button',{name:'连接私人数据'}).click();
  await expect(page.locator('#ths-private-status')).toContainText('113 个按需接口');
  expect(tokenWasBody).toBe(true);expect(queries).toBe(0);
  await page.locator('button[data-endpoint="/api/a-share/prices/snapshot"]').click();
  await page.locator('#ths-private-params input[name="thscodes"]').fill('600519.SH');
  await page.locator('#ths-private-query').click();
  await expect(page.locator('#ths-private-results')).toContainText('SYNTHETIC-THS');
  await expect(page.locator('#ths-private-results')).toContainText('同花顺金融数据 API');
  expect(queries).toBe(1);
  expect(await page.evaluate(t=>Object.values(localStorage).some(v=>v.includes(t)),syntheticToken)).toBe(false);
  await page.getByRole('link',{name:'监控',exact:true}).click();
  const cell=page.locator('tr[data-code="sh600519"] [data-field="volume"]');
  await expect(cell).toHaveText('≈2.50');await expect(cell).toHaveAttribute('title',/同花顺金融数据 API.*供应商量比 999.*本栏为同序列/);
  await expect(page.locator('.watch-table thead [data-field="volume"]')).toHaveText('竞价量比');
  expect(openingCalls).toBeGreaterThanOrEqual(1);
  const before=openingCalls;
  await page.getByRole('link',{name:'同花顺',exact:true}).click();
  await page.locator('#ths-private-logout').click();
  await expect(page.locator('#ths-private-token')).toBeVisible();
  await page.getByRole('link',{name:'监控',exact:true}).click();
  await expect(page.locator('.watch-table thead [data-field="volume"]')).toHaveText('量比');
  await expect(cell).not.toHaveText('≈2.50');
  await page.clock.fastForward(60*1000);expect(openingCalls).toBe(before);
});

test('authenticated existing closed limit-up board consumes equivalent THS fields and separately attributes cause; logout restores legacy board',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T08:10:00Z')});
  const day='2027-01-04';
  const dates=['2026-12-30','2026-12-31',day,'2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',r=>r.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  await page.route('**/api/cache/limit-up?**',r=>r.fulfill({json:{ok:true,data:{limitUpItems:[
    {code:'sh600519',name:'Fixture',market:'sh',price:10,change:1,changePercent:10,amount:1000,limitUpCount:2,firstLimitTime:'09:35',lastLimitTime:'09:35',breakCount:0,source:'aktools-limitUp'}
  ],brokenItems:[]}}}));
  await page.route('**/api/cache/limit-up/reasons**',r=>r.fulfill({json:{ok:true,data:{reasons:[{code:'sh600519',reason:'旧龙虎上榜原因',interpretation:'旧解释'}]}}}));
  let auth=false,queries=0;
  await page.route('**/api/hithink/**',r=>{
    const path=new URL(r.request().url()).pathname;
    if(path.endsWith('/status'))return r.fulfill({json:{enabled:true,authenticated:auth,limits:{minIntervalMs:10000}}});
    if(path.endsWith('/login')){auth=true;return r.fulfill({json:{ok:true,authenticated:true}});}
    if(path.endsWith('/logout')){auth=false;return r.fulfill({json:{ok:true}});}
    if(!auth)return r.fulfill({status:401,json:{ok:false}});
    if(path.endsWith('/catalog'))return r.fulfill({json:{ok:true,endpoints:listHithinkContracts()}});
    if(path.endsWith('/query')){
      queries++;const p=r.request().postDataJSON();expect(p.params.date_ms).toBe(String(Date.parse(day+'T00:00:00+08:00')));
      return r.fulfill({json:{ok:true,result:{provider:THS_SOURCE,endpoint:p.endpoint,query:p.params,data:{pagination:{page:1},
        item:p.endpoint.endsWith('limit-up-pool')?[{thscode:'600519.SH',continue_day_cnt:2,limit_up_reason:'同花顺独立涨停原因'}]:[]}}}});
    }
    return r.fulfill({json:{ok:true,result:{tradeDate:day,items:[],state:'outside-window'}}});
  });
  await page.goto('/#/hithink');
  await page.locator('#ths-private-token').fill('synthetic-owner-only-012345678901234567890123456789012345678901234567');
  await page.getByRole('button',{name:'连接私人数据'}).click();
  await expect(page.locator('#ths-private-status')).toContainText('113 个按需接口');
  await page.getByRole('link',{name:'涨停看板',exact:true}).click();
  const row=page.locator('tr[data-code="sh600519"]').first();
  await expect(row.locator('[data-field="count"]')).toHaveAttribute('title',/同花顺金融数据 API.*同交易日同池/);
  await expect(row.locator('[data-field="reason"]')).toHaveText('旧龙虎上榜原因');
  await expect(row.locator('[data-field="reason"]')).toHaveAttribute('title',/旧解释.*同花顺独立涨停原因/);
  expect(queries).toBe(2);
  await page.getByRole('link',{name:'同花顺',exact:true}).click();
  await page.locator('#ths-private-logout').click();
  await expect(page.locator('#ths-private-token')).toBeVisible();
  await page.getByRole('link',{name:'涨停看板',exact:true}).click();
  await expect(row.locator('[data-field="reason"]')).toHaveText('旧龙虎上榜原因');await expect(row.locator('[data-field="reason"]')).toHaveAttribute('title','旧解释');
  expect(queries).toBe(2);
});
