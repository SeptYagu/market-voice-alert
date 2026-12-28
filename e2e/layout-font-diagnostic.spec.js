import { test, expect } from '@playwright/test';
import { setupApiMocks } from './helpers.js';
test.use({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
test('is mixed-script name on multiple physical lines', async ({page,baseURL}) => {
 await page.clock.setFixedTime(new Date('2026-06-05T14:35:20+08:00'));
 await page.route('**/*', route=> { const url=new URL(route.request().url());return url.origin===baseURL&&!url.pathname.startsWith('/api/')?route.continue():route.abort(); });
 await setupApiMocks(page);
 await page.addInitScript(()=>localStorage.setItem('stock_watch_list',JSON.stringify(['sh600519','sz000858','sh688981','rb2510','if0'])));
 await page.goto('/#/');
 const cell=page.locator('#watch-tbody td.name').filter({hasText:'沪深300连续'});
 await expect(cell).toBeVisible();await page.setViewportSize({width:320,height:844});
 const read=()=>cell.evaluate(el=>{
   const rect=r=>({x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom});
   const all=document.createRange();all.selectNodeContents(el);
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);const chars=[];
   for(let node=walker.nextNode();node;node=walker.nextNode()){for(let i=0;i<node.data.length;i++){const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);chars.push({char:node.data[i],...rect(range.getBoundingClientRect())});}}
   const style=getComputedStyle(el);
   return {text:el.textContent,cell:rect(el.getBoundingClientRect()),range:Array.from(all.getClientRects(),rect),chars,fontFamily:style.fontFamily,fontSize:style.fontSize,lineHeight:style.lineHeight,whiteSpace:style.whiteSpace,overflowWrap:style.overflowWrap,clientWidth:el.clientWidth,scrollWidth:el.scrollWidth};
 });
 const natural=await read();
 await cell.evaluate(el=>{el.style.width='34px';el.style.maxWidth='34px';el.style.whiteSpace='normal';el.style.overflowWrap='anywhere';});
 const forced=await read();
 console.log('LAYOUT-DIAGNOSTIC='+JSON.stringify({natural,forced}));
});
