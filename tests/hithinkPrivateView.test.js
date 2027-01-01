import {createHithinkPrivateViewApi,renderHithinkPrivateView} from '../src/js/views/hithinkPrivateView.js';

const snapshot='/api/a-share/prices/snapshot';
const auction='/api/a-share/auction/snapshot';
const history='/api/a-share/prices/historical';
const entries=[
  {path:snapshot,title:'行情',domain:'a-share',access:'public',params:[{name:'thscodes',type:'string',required:true}]},
  {path:auction,title:'竞价',domain:'a-share',access:'public',params:[{name:'thscodes',type:'string',required:true},
    {name:'stage',type:'enum',enum:['live','final'],default:'final'},{name:'date',type:'string',default:'上海时区当日'}]},
  {path:history,title:'历史日K',domain:'a-share',access:'public',params:[{name:'thscode',type:'string',required:true},
    {name:'interval',type:'string',required:true,default:'1d'}]},
  {path:'/api/futures/contracts/main-list',title:'主力',domain:'futures',access:'public',params:[]},
  {path:'/api/a-share/private',title:'不应出现',domain:'a-share',access:'client-only',params:[]},
  {path:'/api/a-share/dump',title:'不应出现',domain:'a-share',access:'public-dump',params:[]}
];
const event=()=>new Event('submit',{bubbles:true,cancelable:true});
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};}

QUnit.module('同花顺按需页面',hooks=>{
  let root,view;
  hooks.beforeEach(()=>{root=document.createElement('div');document.body.append(root);});
  hooks.afterEach(()=>{view?.destroy();root.remove();view=null;});
  QUnit.test('disabled endpoint never loads catalog or data',async assert=>{
    const calls=[];
    view=renderHithinkPrivateView({root,api:{status:async()=>{calls.push('status');return {enabled:false};},
      catalog:async()=>calls.push('catalog'),query:async()=>calls.push('query')}});
    await view.ready;
    assert.deepEqual(calls,['status']);
    assert.ok(root.textContent.includes('未配置同花顺数据服务'));
    assert.strictEqual(root.querySelector('input[type=password]'),null);
  });
  QUnit.test('available service opens catalog directly for ordinary visitors with no credentials',async assert=>{
    const calls=[];
    view=renderHithinkPrivateView({root,api:{status:async()=>{calls.push('status');return {enabled:true};},
      catalog:async()=>{calls.push('catalog');return {endpoints:entries};},query:async()=>calls.push('query')}});
    await view.ready;
    assert.deepEqual(calls,['status','catalog']);
    assert.strictEqual(root.querySelector('input[type=password]'),null);
    assert.strictEqual(root.querySelector('#ths-private-logout'),null);
    assert.notOk(/登录|所有者|私人会话/.test(root.textContent));
    assert.ok(root.querySelector('#ths-private-query-form'));
  });
  QUnit.test('visitor selects contracts and sends structured params only on submit; preview bounded and escaped',async assert=>{
    const calls=[];
    view=renderHithinkPrivateView({root,api:{status:async()=>({enabled:true}),
      catalog:async()=>{calls.push('catalog');return {endpoints:entries};},
      query:async (path,params)=>{calls.push({path,params});return {ok:true,cached:true,result:{
        provider:'同花顺金融数据 API',receivedAt:Date.now(),data:Array.from({length:240},(_,i)=>({ticker:'<img src=x onerror=alert(1)>',value:i}))}};}}});
    await view.ready;
    assert.deepEqual(calls,['catalog']);
    assert.notOk(root.textContent.includes('不应出现'));
    root.querySelector('[data-endpoint="'+auction+'"]').click();
    assert.strictEqual(root.querySelector('#ths-private-endpoint').value,auction);
    assert.ok(root.textContent.includes('不是已独立核实'));
    root.querySelector('#ths-private-query-form').dispatchEvent(event());
    assert.deepEqual(calls,['catalog'],'missing required value stops request');
    root.querySelector('[name=thscodes]').value='600519.SH';
    root.querySelector('[name=stage]').value='live';
    root.querySelector('#ths-private-query-form').dispatchEvent(event());
    await settle();
    assert.deepEqual(calls,['catalog',{path:auction,params:{thscodes:'600519.SH',stage:'live'}}]);
    assert.strictEqual(root.querySelectorAll('#ths-private-results tbody tr').length,200);
    assert.strictEqual(root.querySelector('#ths-private-results img'),null);
    assert.ok(root.textContent.includes('最多200行'));
    assert.ok(root.textContent.includes('同花顺金融数据 API'));
    assert.ok(root.textContent.includes('来自服务缓存'));
    const next=root.querySelector('[aria-label="下一页"]'),previous=root.querySelector('[aria-label="上一页"]');
    assert.true(previous.disabled);assert.false(next.disabled);
    next.click();
    const rows=root.querySelectorAll('#ths-private-results tbody tr');
    assert.strictEqual(rows.length,40);assert.strictEqual(rows[0].lastChild.textContent,'200');
    assert.strictEqual(rows[39].lastChild.textContent,'239');assert.true(next.disabled);
    assert.true(root.querySelector('#ths-result-position').textContent.includes('第 2/2 页'));
    previous.click();
    assert.strictEqual(root.querySelectorAll('#ths-private-results tbody tr').length,200);
    assert.strictEqual(calls.length,2,'local pagination never repeats API call');
  });
  QUnit.test('401 records across returned groups paginate to the last row; full original fields are lazy safe text',async assert=>{
    let queries=0;
    const long='原始长文本'.repeat(1000)+'末尾<svg onload=alert(1)>';
    const extra=Object.fromEntries(Array.from({length:35},(_,i)=>['field'+i,'v'+i]));
    const returned={first:Array.from({length:201},(_,i)=>({seq:i})),second:Array.from({length:200},(_,i)=>({seq:201+i,
      ...(i===199?{...extra,detail:{nested:[1,{full:long}]}}:{})}))};
    view=renderHithinkPrivateView({root,api:{status:async()=>({enabled:true}),catalog:async()=>({endpoints:entries}),
      query:async()=>{queries++;return {ok:true,result:{data:returned}};}}});
    await view.ready;
    root.querySelector('[name=thscodes]').value='600519.SH';
    root.querySelector('#ths-private-query-form').dispatchEvent(event());await settle();
    const next=root.querySelector('[aria-label="下一页"]'),prev=root.querySelector('[aria-label="上一页"]');
    const rows=()=>root.querySelectorAll('#ths-result-page tbody tr');
    assert.strictEqual(rows().length,200);
    next.click();assert.strictEqual(rows().length,200);assert.strictEqual(rows()[0].firstChild.textContent,'200');
    next.click();assert.strictEqual(rows().length,1);assert.strictEqual(rows()[0].firstChild.textContent,'400');
    assert.true(next.disabled);assert.true(root.querySelector('#ths-result-position').textContent.includes('第 3/3 页'));
    assert.false(root.querySelector('#ths-result-page').textContent.includes('v34'),'table remains bounded to 32 columns');
    assert.strictEqual(root.querySelector('#ths-result-full pre'),null,'complete view is lazy');
    const toggle=root.querySelector('[aria-controls="ths-result-full"]');toggle.click();
    const full=root.querySelector('#ths-result-full pre');
    assert.deepEqual(JSON.parse(full.textContent),returned,'all original rows, columns and long nested strings remain available');
    assert.ok(full.textContent.includes(long));assert.strictEqual(full.querySelector('svg'),null);
    assert.strictEqual(toggle.getAttribute('aria-expanded'),'true');toggle.click();
    assert.strictEqual(root.querySelector('#ths-result-full pre'),null);
    prev.click();assert.strictEqual(rows().length,200);assert.strictEqual(queries,1,'complete view and pages do not query again');
  });
  QUnit.test('switching endpoint and leaving page discard stale result; no automatic data request',async assert=>{
    const pending=deferred();let calls=0;
    view=renderHithinkPrivateView({root,api:{status:async()=>({enabled:true}),
      catalog:async()=>({endpoints:entries}),query:()=>{calls++;return pending.promise;}}});
    await view.ready;
    root.querySelector('[name=thscodes]').value='600519.SH';
    root.querySelector('#ths-private-query-form').dispatchEvent(event());
    root.querySelector('[data-endpoint="'+history+'"]').click();
    assert.strictEqual(root.querySelector('[name=interval]').value,'1d');
    view.destroy();root.replaceChildren();
    pending.resolve({ok:true,result:{data:[{s:'stale-result-data'}]}});await settle();
    assert.strictEqual(calls,1);assert.notOk(root.textContent.includes('stale-result-data'));
  });
  QUnit.test('default client never sends key in URL or logs, only same-origin structured POST',async assert=>{
    const seen=[];
    const api=createHithinkPrivateViewApi(async(url,init)=>{seen.push({url,...init});return {ok:true,json:async()=>({ok:true})};});
    await api.status();await api.catalog();await api.query(auction,{thscodes:'600519.SH'});
    assert.deepEqual(seen.map(r=>r.url),['/api/hithink/status','/api/hithink/catalog','/api/hithink/query']);
    assert.true(seen.every(r=>r.credentials==='same-origin'&&r.cache==='no-store'));
    assert.deepEqual(seen.map(r=>r.method),['GET','GET','POST']);
    assert.deepEqual(JSON.parse(seen[2].body),{endpoint:auction,params:{thscodes:'600519.SH'}});
    assert.false(seen.some(r=>Object.keys(r.headers||{}).some(k=>/api-key/i.test(k))));
    assert.strictEqual(api.login,undefined);assert.strictEqual(api.logout,undefined);
  });
});
