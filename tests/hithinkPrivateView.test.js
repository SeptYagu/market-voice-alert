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

QUnit.module('私人同花顺按需页面',hooks=>{
  let root,view;
  hooks.beforeEach(()=>{root=document.createElement('div');document.body.append(root);});
  hooks.afterEach(()=>{view?.destroy();root.remove();view=null;});
  QUnit.test('disabled endpoint never loads catalog or data',async assert=>{
    const calls=[];
    view=renderHithinkPrivateView({root,api:{status:async()=>{calls.push('status');return {enabled:false,authenticated:false};},
      catalog:async()=>calls.push('catalog'),query:async()=>calls.push('query')}});
    await view.ready;
    assert.deepEqual(calls,['status']);
    assert.ok(root.textContent.includes('未配置私人数据服务'));
    assert.strictEqual(root.querySelector('input[type=password]'),null);
  });
  QUnit.test('login clears credential synchronously and only requests catalog after authentication',async assert=>{
    let authenticated=false;const calls=[],login=deferred();
    const api={status:async()=>({enabled:true,authenticated}),catalog:async()=>{calls.push('catalog');return {endpoints:entries};},
      login:token=>{calls.push(token);return login.promise;},query:async()=>calls.push('query')};
    view=renderHithinkPrivateView({root,api});await view.ready;
    const input=root.querySelector('#ths-private-token');input.value='synthetic-private-owner-credential';
    input.closest('form').dispatchEvent(event());
    assert.strictEqual(input.value,'');
    assert.deepEqual(calls,['synthetic-private-owner-credential']);
    authenticated=true;login.resolve({ok:true});await settle();
    assert.deepEqual(calls,['synthetic-private-owner-credential','catalog']);
    assert.notOk(root.textContent.includes('synthetic-private-owner-credential'));
    assert.strictEqual(root.querySelector('#ths-private-token'),null);
    assert.ok(root.querySelector('#ths-private-query-form'));
  });
  QUnit.test('authenticated user selects contracts and sends structured params only on submit; preview bounded and escaped',async assert=>{
    const calls=[];
    view=renderHithinkPrivateView({root,api:{status:async()=>({enabled:true,authenticated:true}),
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
  });
  QUnit.test('switching endpoint and logout discard stale result; no automatic data request',async assert=>{
    let authenticated=true;const pending=deferred();let calls=0;
    view=renderHithinkPrivateView({root,api:{status:async()=>({enabled:true,authenticated}),
      catalog:async()=>({endpoints:entries}),query:()=>{calls++;return pending.promise;},
      logout:async()=>{authenticated=false;return {ok:true};}}});
    await view.ready;
    root.querySelector('[name=thscodes]').value='600519.SH';
    root.querySelector('#ths-private-query-form').dispatchEvent(event());
    root.querySelector('[data-endpoint="'+history+'"]').click();
    assert.strictEqual(root.querySelector('[name=interval]').value,'1d');
    root.querySelector('#ths-private-logout').click();await settle();
    pending.resolve({ok:true,result:{data:[{s:'stale-sensitive-data'}]}});await settle();
    assert.strictEqual(calls,1);assert.notOk(root.textContent.includes('stale-sensitive-data'));
    assert.ok(root.querySelector('#ths-private-token'));
  });
  QUnit.test('default client never sends key in URL or logs, only same-origin structured POST',async assert=>{
    const seen=[];
    const api=createHithinkPrivateViewApi(async(url,init)=>{seen.push({url,...init});return {ok:true,json:async()=>({ok:true})};});
    await api.login('synthetic-owner');await api.query(auction,{thscodes:'600519.SH'});await api.logout();
    assert.deepEqual(seen.map(r=>r.url),['/api/hithink/login','/api/hithink/query','/api/hithink/logout']);
    assert.true(seen.every(r=>r.credentials==='same-origin'&&r.cache==='no-store'&&r.method==='POST'));
    assert.deepEqual(JSON.parse(seen[0].body),{token:'synthetic-owner'});
    assert.deepEqual(JSON.parse(seen[1].body),{endpoint:auction,params:{thscodes:'600519.SH'}});
    assert.false(seen.some(r=>Object.keys(r.headers).some(k=>/api-key/i.test(k))));
  });
});
