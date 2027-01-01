import { test, expect } from '@playwright/test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setupApiMocks, stubWebSpeech, stubNotification } from './helpers.js';
import { THS_SOURCE } from '../server/hithink/client.js';
import { archiveQualifiedCapture } from '../server/hithink/openingCapture.js';

test('private research CLI report is usable in a real browser including mobile and escapes every provider string',async({page})=>{
  const root=await mkdtemp(join(tmpdir(),'hithink-report-e2e-'));
  try{
    const input=join(root,'synthetic.json'),out=join(root,'report.html');
    const fixture={provider:THS_SOURCE,endpoint:'/api/a-share/special-data/hot-stock-list',query:{period:'day'},data:{timestamp:123,
      item:[{ticker:'600519',name:'Synthetic <img src=x onerror=alert(1)>',heat:'fixture',rank_change:null},{ticker:'000001',name:'Synthetic 2',heat:'fixture',rank_change:0}]}};
    await writeFile(input,JSON.stringify(fixture),{mode:0o600});
    await promisify(execFile)(process.execPath,['scripts/hithink-data.mjs','report','--input',input,'--out',out]);
    const seen=[];page.on('request',r=>{if(/^https?:/.test(r.url()))seen.push(r.url());});
    await page.goto(pathToFileURL(out).href);
    await expect(page.getByRole('heading',{name:'同花顺金融数据 · 私人研究'})).toBeVisible();
    await expect(page.locator('.meta')).toContainText('同花顺金融数据 API');
    await expect(page.getByRole('row')).toHaveCount(3);
    await expect(page.getByText('Synthetic <img src=x onerror=alert(1)>',{exact:true})).toBeVisible();
    await expect(page.locator('img')).toHaveCount(0);
    await expect(page.getByRole('row').nth(1)).toContainText('—');
    await expect(page.getByRole('row').nth(2)).toContainText('0');
    await page.setViewportSize({width:360,height:780});
    await expect(page.getByRole('heading',{name:'同花顺金融数据 · 私人研究'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    expect(seen).toEqual([]);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('existing market monitor imports independently qualified private THS days and uses its own yesterday ratio, not supplier ratio',async({page})=>{
  await stubWebSpeech(page);await stubNotification(page);await setupApiMocks(page);
  await page.clock.install({time:new Date('2027-01-04T01:27:00Z')});
  await page.addInitScript(()=>{localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519']));localStorage.setItem('app_settings',JSON.stringify({auctionViewEnabled:true}));});
  const dates=['2026-12-30','2026-12-31','2027-01-04','2027-01-05'];
  await page.route('**/api/cache/calendar/trade-dates**',route=>route.fulfill({json:{ok:true,data:{dates,cachedOpeningReference:true}}}));
  await page.route('**/api/cache/intraday**',route=>{
    const q=new URL(route.request().url()).searchParams;
    if(q.get('cachedOpeningReference')!=='1')return route.fallback();
    return route.fulfill({json:{ok:true,source:'cache',data:{code:q.get('auctionCode'),source:'none',items:[]}}});
  });
  const records=[dates[1],dates[2]].map((day,i)=>{
    const volume=i===0?100:250,at=Date.parse(day+'T09:26:00+08:00');
    const capture={kind:'hithink-opening-observations-v1',provider:THS_SOURCE,tradeDate:day,verifiedTradingDays:dates,captures:[{
      provider:THS_SOURCE,endpoint:'/api/a-share/auction/snapshot',query:{thscodes:'600519.SH',stage:'final'},requestId:'synthetic-browser-fixture',
      requestedAt:at,receivedAt:at+100,data:{timestamp:at+50,auction_phase:'final',data_status:'ready',item:[{
        thscode:'600519.SH',auction_price:10,auction_volume:volume,auction_amount:volume*10,auction_volume_ratio:999
      }]}
    }]};
    return archiveQualifiedCapture({capture,evidence:[{type:'independent-final-opening-match',tradeDate:day,thscode:'600519.SH',
      volumeUnit:'share',executedShares:volume,executedPrice:10}],authorizationRef:'synthetic-browser-fixture'});
  });
  await page.goto('/');
  const ratio=page.locator('tr[data-code="sh600519"] [data-field="volume"]');
  await expect(ratio).toHaveText('—');
  await page.locator('#auction-import-files').setInputFiles(records.map(doc=>({name:doc.tradeDate+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))})));
  await expect(ratio).toHaveText('2.50');await expect(ratio).toHaveAttribute('title',/已确认开盘竞价量比.*来源：同花顺金融数据 API.*自行计算/);
  expect(await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>r.name.includes('aicubes.cn')).length)).toBe(0);
});
