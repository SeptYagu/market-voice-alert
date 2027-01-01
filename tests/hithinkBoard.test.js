import { boardFieldMigration, createHithinkBoardDisplay } from '../src/js/services/hithinkBoard.js';
QUnit.module('Private THS existing limit-up board field migration');
QUnit.test('only same-day same-pool equivalent fields or missing fields migrate, causes stay distinct',assert=>{
  const old={code:'sh600519',source:'aktools-limitUp',limitUpCount:2,reason:'旧上榜原因'};
  const row={code:old.code,kind:'limitUp',count:2,breakCount:null,amount:null,cause:'供应商涨停原因'};
  assert.deepEqual(boardFieldMigration(old,row),[{key:'count',oldKey:'limitUpCount',value:2,eligible:true},{key:'cause',value:'供应商涨停原因',eligible:true}]);
  assert.notOk(boardFieldMigration({...old,limitUpCount:3},row)[0].eligible);
  assert.deepEqual(boardFieldMigration({...old,source:'aktools-broken'},row),[]);
  const broken=boardFieldMigration({code:old.code,source:'aktools-broken',breakCount:null,amount:0},{code:old.code,kind:'broken',breakCount:0,amount:1000});
  assert.ok(broken[0].eligible);assert.notOk(broken[1].eligible);
});
QUnit.test('actual board DOM consumes authorized matching fields, preserves legacy causes/sort and restores on logout; no holiday or anonymous request',async assert=>{
  const day='2027-01-04',dates=['2026-12-31',day,'2027-01-05'];
  let active=false,now=new Date(day+'T15:10:00+08:00'),calls=0;const root=document.createElement('section');
  root.innerHTML='<table><tbody><tr data-code="sh600519"><td data-field="count">2 板</td><td data-field="reason" title="旧解读">旧上榜原因</td></tr></tbody></table>';document.body.append(root);
  const old=[{code:'sh600519',source:'aktools-limitUp',limitUpCount:2}];
  const api={authenticated:()=>active,generation:()=>0,query:async(endpoint,params)=>{
    calls++;assert.strictEqual(params.date_ms,String(Date.parse(day+'T00:00:00+08:00')));
    return {ok:true,result:{provider:'同花顺金融数据 API',endpoint,query:{...params},data:{pagination:{page:1},item:endpoint.endsWith('limit-up-pool')?[{thscode:'600519.SH',continue_day_cnt:2,limit_up_reason:'新增原因'}]:[]}}};
  }};
  const board=createHithinkBoardDisplay(api,{clock:()=>now,onChange:()=>board.decorate(root,day,old)});
  await board.refresh(day,dates,old);assert.strictEqual(calls,0);
  active=true;now=new Date('2027-01-01T15:10:00+08:00');await board.refresh(day,dates,old);assert.strictEqual(calls,0);
  now=new Date(day+'T15:10:00+08:00');await board.refresh(day,dates,old);assert.strictEqual(calls,2);
  const count=root.querySelector('[data-field=count]'),reason=root.querySelector('[data-field=reason]');
  assert.ok(count.title.includes('同花顺金融数据 API'));assert.strictEqual(reason.textContent,'旧上榜原因');assert.ok(reason.title.includes('新增原因'));
  await board.refresh(day,dates,old);assert.strictEqual(calls,2,'no repeated closed board queries');
  active=false;board.clear();assert.strictEqual(count.title,'');assert.strictEqual(reason.title,'旧解读');root.remove();
});
