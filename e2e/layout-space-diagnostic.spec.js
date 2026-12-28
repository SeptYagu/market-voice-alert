import {test,expect} from '@playwright/test';
import {setupApiMocks} from './helpers.js';
import {createHash} from 'node:crypto';
test.use({timezoneId:'Asia/Shanghai',locale:'zh-CN'});
const widths=[320,321,324,328,330,340,360,390,672,673,768,895,896,1215,1216,1217,1220,1224,1248,1280,1440];
const proposal="@media (max-width: 20.5rem) { :root { --gutter: var(--space-02); } }\n@media (min-width: 76rem) and (max-width: 78rem) {\n  .watch-table > thead > tr > th.name, #watch-tbody > tr[data-code] > td.name { padding-inline: var(--space-02); }\n}";
test.beforeEach(async({page,baseURL})=>{
 await page.clock.setFixedTime(new Date('2026-06-05T14:35:20+08:00'));
 await page.route('**/*',route=>{const u=new URL(route.request().url());return u.origin===baseURL&&!u.pathname.startsWith('/api/')?route.continue():route.abort()});
 await setupApiMocks(page);
});
const read=page=>page.evaluate(()=>{
 const t=cell=>{
  const r=document.createRange();r.selectNodeContents(cell);const rs=Array.from(r.getClientRects()).filter(x=>x.width>0);
  const b=cell.getBoundingClientRect(),s=getComputedStyle(cell);
  return {text:cell.textContent,lines:new Set(rs.map(x=>x.top)).size,inside:rs.every(x=>x.left>=b.left-1&&x.right<=b.right+1),
    width:b.width,maxLine:Math.max(0,...rs.map(x=>x.width)),padding:[s.paddingLeft,s.paddingRight],size:s.fontSize};
 };
 const rows=Array.from(document.querySelectorAll('#watch-tbody>tr[data-code]'));
 const r=rows.find(x=>x.querySelector('td.name').textContent==='沪深300连续')||rows[0];
 const watch=document.querySelector('.watch-panel').getBoundingClientRect(),mom=document.querySelector('#momentum-section').getBoundingClientRect();
 const voice=document.querySelector('#voice-bar').getBoundingClientRect();
 return {overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,align:watch.left===mom.left,watch:[watch.left,watch.width],voice:[voice.left,voice.width],
   name:t(r.querySelector('td.name')),price:t(r.querySelector('td[data-field="price"]')),priceAll:rows.every(x=>{const y=t(x.querySelector('td[data-field="price"]'));return y.lines===1&&y.inside}),
   touch: ['check','sub','op'].map(x=>r.querySelector('td[data-field="'+x+'"]').getBoundingClientRect().width)};
});
for(const mode of ['names','large'])test('geometry budgets '+mode,async({page})=>{
 if(mode==='names'){
  await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519','sz000858','sh688981','rb2510','if0'])));
  await page.goto('/#/');await expect(page.locator('#watch-tbody td.name').filter({hasText:'沪深300连续'})).toBeVisible();
 }else{
  await page.route('**/api/tencent**',route=>route.fulfill({status:200,body:''}));
  await page.route('**/api/eastmoney/qt/**',route=>route.fulfill({json:{data:{f43:12345678,f57:'600519',f58:'合成超长标的名称ABCDEFGHIJKLMN普通股',f60:10000000,f107:1}}}));
  await page.goto('/#/');await page.locator('#code-input').fill('sh600519');await page.locator('#code-input').press('Enter');
  await expect(page.locator('#watch-tbody td[data-field="price"]')).toHaveText('123456.78');
 }
 const data=[];
 for(const width of widths){
  await page.setViewportSize({width,height:844});await page.evaluate(()=>document.fonts.ready);
  const baseline=await read(page);
  const snapshot=[390,896,1280,1440].includes(width)&&mode==='names';
  const before= snapshot?createHash('sha256').update(await page.screenshot({animations:'disabled'})).digest('hex'):null;
  const tag=await page.addStyleTag({content:proposal});
  const candidate=await read(page);
  const after=snapshot?createHash('sha256').update(await page.screenshot({animations:'disabled'})).digest('hex'):null;
  data.push({width,baseline,candidate,unchanged:before===null?null:before===after});
  await tag.evaluate(e=>e.remove());
 }
 console.log('SPACE-BUDGET-'+mode+'='+JSON.stringify(data));
});
