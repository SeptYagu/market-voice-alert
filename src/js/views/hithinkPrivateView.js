import { el } from './ui.js';

const SOURCE = '同花顺金融数据 API';
const LIMIT = 200;
const DOMAINS = {'a-share':'A股行情与特色数据',index:'板块与指数',fund:'基金',futures:'期货',
  options:'期权','hk-share':'港股新股',meta:'标的与交易日历',news:'资讯与公告'};
const SHORTCUTS = [
  ['行情快照','/api/a-share/prices/snapshot'],
  ['集合竞价','/api/a-share/auction/snapshot'],
  ['短线风向标','/api/a-share/auction/short-term-benchmark'],
  ['龙虎榜','/api/a-share/special-data/dragon-tiger-list'],
  ['连板天梯','/api/a-share/special-data/limit-up-ladder'],
  ['涨停池','/api/a-share/special-data/limit-up-pool'],
  ['跌停池','/api/a-share/special-data/limit-down-pool'],
  ['炸板池','/api/a-share/special-data/limit-break-pool'],
  ['异动股票','/api/a-share/special-data/abnormal-monitor-list'],
  ['个股异动原因','/api/a-share/special-data/anomaly-analysis-stock'],
  ['同花顺热股榜','/api/a-share/special-data/hot-stock-list'],
  ['板块与指数','/api/a-share-index/catalog/ths-index-list'],
  ['基金行情','/api/fund/market/snapshot'],
  ['期货主力','/api/futures/contracts/main-list'],
  ['标的搜索','/api/meta/tickers/search'],
  ['历史日K','/api/a-share/prices/historical'],
  ['基金回测','/api/fund/backtest/result']
];
const errorText = status => status === 401 || status === 403 ? '认证或访问受限，请检查所有者会话与数据权限。' :
  status === 429 ? '请求受限，请稍后手动再试。本页不会自动重试。' :
    status === 400 || status === 422 ? '请求参数不符合契约，请核对后手动再试。' :
      '操作未成功，请检查服务配置或稍后手动再试。';

export function createHithinkPrivateViewApi(fetchImpl = globalThis.fetch) {
  async function request(path, body) {
    const init = { method:body === undefined ? 'GET' : 'POST', credentials:'same-origin',cache:'no-store' };
    if (body !== undefined) { init.headers={'Content-Type':'application/json'}; init.body=JSON.stringify(body); }
    const response=await fetchImpl('/api/hithink/'+path,init);
    if(!response.ok)return {ok:false,statusCode:response.status};
    try{return await response.json();}catch{return {ok:false,statusCode:502};}
  }
  return {status:()=>request('status'),catalog:()=>request('catalog'),login:token=>request('login',{token}),
    logout:()=>request('logout',{}),query:(endpoint,params)=>request('query',{endpoint,params})};
}

function compact(value, depth=0) {
  if (value === null || value === undefined) return '—';
  if(typeof value==='string')return value.length>450?value.slice(0,450)+'…':value;
  if(typeof value!=='object')return String(value);
  if(Array.isArray(value))return depth>=2?'数组（'+value.length+'项）':'['+
    value.slice(0,4).map(v=>compact(v,depth+1)).join('；')+(value.length>4?'；…（共'+value.length+'项）':'')+']';
  const keys=Object.keys(value);
  return depth>=2?'对象（'+keys.length+'项）':'{'+keys.slice(0,6).map(k=>k+': '+compact(value[k],depth+1)).join('；')+
    (keys.length>6?'；…':'')+'}';
}
function timeLabel(value){
  if(value===null||value===undefined||value==='')return '未提供';
  const d=new Date(value);
  return Number.isFinite(d.getTime())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium'}).format(d):'未提供有效时间';
}
function showResult(container,result,cached){
  let rendered=0,total=0,compacted=false;
  const parts=[el('p',{class:'muted'},'数据来源：'+SOURCE+' · 请求接收时间（北京时间）：'+timeLabel(result.receivedAt)+
    (cached?' · 来自服务缓存':'')+'。请求接收时间不是逐证券源行情时刻。')];
  const heading=name=>el('h3',{},name||'数据记录');
  function table(name,rows){
    total+=rows.length;
    const count=Math.min(rows.length,Math.max(0,LIMIT-rendered));
    if(!count){if(!rows.length&&rendered<LIMIT)parts.push(heading(name),el('p',{},'本次返回无记录。'));return;}
    const shown=rows.slice(0,count),keys=new Set();
    for(const row of shown){
      if(row&&typeof row==='object'&&!Array.isArray(row)){for(const key of Object.keys(row))keys.add(key);}
      else keys.add('值');
    }
    const columns=[...keys].slice(0,32);
    if(keys.size>columns.length)compacted=true;
    const body=el('tbody',{});
    for(const row of shown)body.append(el('tr',{},...columns.map(key=>{
      const v=row&&typeof row==='object'&&!Array.isArray(row)?row[key]:key==='值'?row:undefined;
      if(typeof v==='string'&&v.length>450||v&&typeof v==='object')compacted=true;
      return el('td',{},compact(v));
    })));
    rendered+=count;
    parts.push(heading(name),el('div',{class:'table-wrap'},el('table',{'aria-label':name||'数据记录'},
      el('thead',{},el('tr',{},...columns.map(k=>el('th',{scope:'col'},k)))),body)));
  }
  function visit(name,value,depth){
    if(Array.isArray(value)){table(name,value);return;}
    if(!value||typeof value!=='object'||depth>=3){table(name,[{'值':value}]);return;}
    const entries=Object.entries(value);
    const scalar=entries.filter(([,v])=>v===null||typeof v!=='object');
    if(scalar.length)table(name||'返回字段',scalar.map(([k,v])=>({'字段':k,'值':v})));
    for(const [k,v] of entries)if(v&&typeof v==='object')visit(name?name+' / '+k:k,v,depth+1);
    if(!entries.length&&rendered<LIMIT)parts.push(heading(name),el('p',{},'本次返回空对象。'));
  }
  if(result.data===null||result.data===undefined)parts.push(el('p',{},'本次没有可显示的数据，不能据此认定为零。'));
  else visit('',result.data,0);
  if(total>LIMIT||compacted)parts.push(el('p',{role:'status'},'本页预览 '+rendered+'/'+total+
    ' 行（最多200行），复杂字段以摘要展示。请缩小查询条件；不会自动拉取后续分页。'));
  container.replaceChildren(...parts);
}
function literal(p){
  if(p.default===undefined||p.default===null)return '';
  const v=String(p.default);
  return /^[A-Za-z0-9_,.-]+$/.test(v)?v:'';
}
function inputFor(p,index){
  const id='ths-private-param-'+index;
  const choices=Array.isArray(p.enum)?p.enum:p.type==='boolean'?['true','false']:[];
  let input;
  if(choices.length){
    input=el('select',{id,name:p.name,required:p.required===true},
      el('option',{value:''},p.required?'请选择':'省略（供应商默认）'),
      ...choices.map(v=>el('option',{value:String(v)},String(v))));
    if(choices.includes(literal(p)))input.value=literal(p);
  }else{
    input=el('input',{id,name:p.name,type:'text',autocomplete:'off',required:p.required===true,
      inputmode:['long','integer','number'].includes(p.type)?'decimal':null,maxlength:'16000',
      placeholder:p.default!==undefined?'默认：'+String(p.default):p.type||'string'});
    if(p.required||['limit','size'].includes(p.name))input.value=literal(p);
  }
  return {input,node:el('div',{class:'toolbar-controls'},el('label',{for:id},p.name+(p.required?' *':'')),input,
    el('small',{},[p.type,p.constraint].filter(Boolean).join(' · ')))};
}

export function renderHithinkPrivateView({root,header=null,api=createHithinkPrivateViewApi()}={}){
  const page=el('main',{class:'market-content',id:'hithink-private-view'});
  const state=el('p',{role:'status','aria-live':'polite',id:'ths-private-status'},'正在检查私人会话…');
  const controls=el('div',{id:'ths-private-controls'});
  const results=el('section',{class:'panel ctl-bar',id:'ths-private-results','aria-label':'同花顺查询结果'});
  page.append(el('section',{class:'panel ctl-bar','aria-labelledby':'ths-private-title'},
    el('h2',{id:'ths-private-title'},'同花顺金融数据 · 私人研究'),state,controls),results);
  root.replaceChildren(...(header?[header]:[]),page);
  let alive=true,generation=0,queryGeneration=0,tokenField=null;
  const current=()=>alive&&page.parentNode===root;
  const say=s=>{if(current())state.textContent=s;};
  const error=r=>errorText(r?.statusCode??r?.status);
  const invalidate=()=>{queryGeneration++;results.replaceChildren();};
  const clearToken=()=>{if(tokenField)tokenField.value='';tokenField=null;};

  function showLogin(){
    invalidate();clearToken();
    tokenField=el('input',{type:'password',id:'ths-private-token',required:true,autocomplete:'current-password',maxlength:'512'});
    const field=tokenField,button=el('button',{type:'submit',class:'btn-primary'},'连接私人数据');
    const form=el('form',{class:'toolbar-controls',on:{submit:async event=>{
      event.preventDefault();
      if(button.disabled||!current())return;
      const token=field.value;field.value='';
      if(!token)return;
      button.disabled=true;say('正在验证所有者会话…');
      const job=++generation;
      try{
        const r=await api.login(token);
        if(!current()||job!==generation)return;
        if(r?.ok===false){say(error(r));button.disabled=false;return;}
        await refreshSession();
      }catch{if(current()&&job===generation){say(errorText());button.disabled=false;}}
    }}},el('label',{for:field.id},'所有者访问凭据'),field,button);
    controls.replaceChildren(el('p',{},'仅授权所有者可用。请输入管理员安全提供的私人访问凭据，不是同花顺 API Key。'),form);
    say('未登录私人数据服务。公开行情继续使用原数据源。');
  }
  function showUnavailable(){
    invalidate();clearToken();
    controls.replaceChildren(el('p',{},'私人同花顺入口尚未启用，请由运营者在既有服务端安全配置。公开行情不受影响。'));
    say('未配置私人数据服务。');
  }
  async function refreshSession(){
    const job=++generation;invalidate();clearToken();
    try{
      const session=await api.status();
      if(!current()||job!==generation)return;
      if(session?.ok===false){say(error(session));return;}
      if(!session?.enabled){showUnavailable();return;}
      if(!session.authenticated){showLogin();return;}
      say('私人会话已连接，正在读取接口目录…');controls.replaceChildren();
      const catalog=await api.catalog();
      if(!current()||job!==generation)return;
      if(!Array.isArray(catalog?.endpoints)){
        if(catalog?.statusCode===401||catalog?.statusCode===403){showLogin();return;}
        say(error(catalog));return;
      }
      showCatalog(catalog.endpoints);
    }catch{if(current()&&job===generation){say(errorText());controls.replaceChildren();}}
  }
  function showCatalog(entries){
    const endpoints=entries.filter(e=>e?.access==='public'&&typeof e.path==='string'&&/^\/api\/[a-z0-9/-]+$/.test(e.path)&&Array.isArray(e.params));
    const byPath=new Map(endpoints.map(e=>[e.path,e]));
    const domains=[...new Set(endpoints.map(e=>e.domain||'其他'))];
    const domainSelect=el('select',{id:'ths-private-domain','aria-label':'数据领域'},
      ...domains.map(d=>el('option',{value:d},DOMAINS[d]||d)));
    const endpointSelect=el('select',{id:'ths-private-endpoint','aria-label':'数据接口'});
    const parameters=el('div',{id:'ths-private-params'});
    const formStatus=el('p',{role:'status','aria-live':'polite',id:'ths-private-query-status'});
    const submit=el('button',{type:'submit',class:'btn-primary',id:'ths-private-query'},'查询所选接口');
    let active=null,fields=[];
    function buildFields(){
      invalidate();formStatus.textContent='';submit.disabled=false;
      active=byPath.get(endpointSelect.value);
      fields=(active?.params||[]).filter(p=>typeof p.name==='string').map(inputFor);
      parameters.replaceChildren(...fields.map(f=>f.node));
      if(!active){submit.disabled=true;return;}
      if(active.path.includes('/auction/'))parameters.prepend(el('p',{},'实时竞价的虚拟量与供应商终态量、供应商量比按其自身口径展示，不是已独立核实的上个交易日开盘成交量比。'));
      if(active.path.includes('/historical')||active.path.includes('/backtest/'))parameters.prepend(el('p',{},'按契约指定日期、周期及复权口径。历史数据与回测结果不代表未来表现。'));
      if(!fields.length)parameters.append(el('p',{},'此接口不需要参数。'));
    }
    function setDomain(domain,endpoint){
      domainSelect.value=domain;
      endpointSelect.replaceChildren(...endpoints.filter(e=>(e.domain||'其他')===domain).map(e=>el('option',{value:e.path},e.title||e.path)));
      if(endpoint&&byPath.has(endpoint))endpointSelect.value=endpoint;
      buildFields();
    }
    domainSelect.addEventListener('change',()=>setDomain(domainSelect.value));
    endpointSelect.addEventListener('change',buildFields);
    const form=el('form',{id:'ths-private-query-form',on:{submit:async event=>{
      event.preventDefault();
      if(!active||submit.disabled||!current())return;
      if(fields.some(({input})=>input.required&&!input.value.trim())){formStatus.textContent='请填写所有必填参数。';return;}
      const endpoint=active.path;
      const params=Object.fromEntries(fields.flatMap(({input})=>input.value.trim()?[[input.name,input.value.trim()]]:[]));
      const job=++queryGeneration;results.replaceChildren();submit.disabled=true;formStatus.textContent='查询中…';
      try{
        const r=await api.query(endpoint,params);
        if(!current()||job!==queryGeneration)return;
        if(!r?.ok||!r.result){formStatus.textContent=error(r);if(r?.statusCode===401)await refreshSession();return;}
        formStatus.textContent='查询完成。';showResult(results,r.result,r.cached);
      }catch{if(current()&&job===queryGeneration)formStatus.textContent=errorText();}
      finally{if(current()&&job===queryGeneration)submit.disabled=false;}
    }}},el('div',{class:'toolbar-controls','aria-label':'按领域选择接口'},
      el('label',{for:domainSelect.id},'领域'),domainSelect,el('label',{for:endpointSelect.id},'接口'),endpointSelect),parameters,submit,formStatus);
    const logout=el('button',{type:'button',id:'ths-private-logout',class:'btn-plain',on:{click:async()=>{
      if(logout.disabled)return;
      logout.disabled=true;invalidate();submit.disabled=true;const job=++generation;
      try{
        const r=await api.logout();
        if(!current()||job!==generation)return;
        if(r?.ok===false){say(error(r));logout.disabled=false;submit.disabled=false;return;}
        await refreshSession();
      }catch{if(current()&&job===generation){say(errorText());logout.disabled=false;submit.disabled=false;}}
    }}},'退出私人会话');
    const quick=el('div',{class:'list-actions','aria-label':'常用接口'},...SHORTCUTS.filter(([,path])=>byPath.has(path)).map(([label,path])=>
      el('button',{type:'button','data-endpoint':path,on:{click:()=>{const e=byPath.get(path);setDomain(e.domain||'其他',path);}}},label)));
    controls.replaceChildren(logout,el('p',{},'来源：'+SOURCE+'。按需查询仅对授权所有者开放，不自动扫市场或追加分页。'),
      el('h3',{},'常用数据'),quick,form);
    if(endpoints.length){const e=byPath.get('/api/a-share/prices/snapshot')||endpoints[0];setDomain(e.domain||'其他',e.path);}
    else{submit.disabled=true;formStatus.textContent='本次目录无可用公开接口。';}
    say('私人会话已连接 · '+endpoints.length+' 个按需接口。');
  }
  const ready=refreshSession();
  return {ready,destroy(){alive=false;generation++;queryGeneration++;clearToken();results.replaceChildren();controls.replaceChildren();}};
}
