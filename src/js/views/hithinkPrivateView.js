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
const errorText = status => status === 401 || status === 403 ? '数据访问受限，请检查服务配置与数据权限。' :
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
  return {status:()=>request('status'),catalog:()=>request('catalog'),query:(endpoint,params)=>request('query',{endpoint,params})};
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
  const source=el('p',{class:'muted'},'数据来源：'+SOURCE+' · 请求接收时间（北京时间）：'+timeLabel(result.receivedAt)+
    (cached?' · 来自服务缓存':'')+'。请求接收时间不是逐证券源行情时刻。');
  if(result.data===null||result.data===undefined){
    container.replaceChildren(source,el('p',{},'本次没有可显示的数据，不能据此认定为零。'));return;
  }
  const groups=[];let total=0;
  const heading=name=>el('h3',{},name||'数据记录');
  function collect(name,rows,emptyText='本次返回无记录。'){
    groups.push({name,rows,offset:total,emptyText});total+=rows.length;
  }
  function visit(name,value,depth){
    if(Array.isArray(value)){collect(name,value);return;}
    if(!value||typeof value!=='object'||depth>=3){collect(name,[{'值':value}]);return;}
    const entries=Object.entries(value);
    const scalar=entries.filter(([,v])=>v===null||typeof v!=='object');
    if(scalar.length)collect(name||'返回字段',scalar.map(([k,v])=>({'字段':k,'值':v})));
    for(const [k,v] of entries)if(v&&typeof v==='object')visit(name?name+' / '+k:k,v,depth+1);
    if(!entries.length)collect(name,[],'本次返回空对象。');
  }
  visit('',result.data,0);
  function table(name,shown){
    const keys=new Set();
    for(const row of shown){
      if(row&&typeof row==='object'&&!Array.isArray(row)){for(const key of Object.keys(row))keys.add(key);}
      else keys.add('值');
    }
    const columns=[...keys].slice(0,32);
    const body=el('tbody',{});
    for(const row of shown)body.append(el('tr',{},...columns.map(key=>{
      const v=row&&typeof row==='object'&&!Array.isArray(row)?row[key]:key==='值'?row:undefined;
      return el('td',{},compact(v));
    })));
    return el('div',{class:'table-wrap'},el('table',{'aria-label':name||'数据记录'},
      el('thead',{},el('tr',{},...columns.map(k=>el('th',{scope:'col'},k)))),body));
  }
  let page=0;
  const pages=Math.max(1,Math.ceil(total/LIMIT));
  const pageContent=el('div',{id:'ths-result-page'});
  const position=el('span',{role:'status','aria-live':'polite',id:'ths-result-position'});
  const previous=el('button',{type:'button','aria-label':'上一页',on:{click:()=>{if(page>0){page--;renderPage();}}}},'上一页');
  const next=el('button',{type:'button','aria-label':'下一页',on:{click:()=>{if(page+1<pages){page++;renderPage();}}}},'下一页');
  function renderPage(){
    const start=page*LIMIT,end=Math.min(start+LIMIT,total);
    const parts=[];
    for(const group of groups){
      const {name,rows,offset,emptyText}=group;
      if(!rows.length){if(page===0)parts.push(heading(name),el('p',{},emptyText));continue;}
      const from=Math.max(0,start-offset),to=Math.min(rows.length,end-offset);
      if(from<to)parts.push(heading(name),table(name,rows.slice(from,to)));
    }
    pageContent.replaceChildren(...parts);
    position.textContent='本次返回 '+total+' 行 · '+(total?start+1:0)+'–'+end+' · 第 '+(page+1)+'/'+pages+' 页（每页最多200行）';
    previous.disabled=page===0;next.disabled=page+1>=pages;
  }
  renderPage();
  // Keep the table bounded. Full data is generated only on explicit request,
  // and inserted as text instead of interpreting provider strings as HTML.
  const full=el('div',{id:'ths-result-full',class:'table-wrap',hidden:true});
  const toggle=el('button',{type:'button','aria-controls':full.id,'aria-expanded':'false',on:{click:()=>{
    if(full.hidden){
      full.replaceChildren(el('pre',{},JSON.stringify(result.data,null,2)));
      full.hidden=false;toggle.textContent='收起完整返回数据';toggle.setAttribute('aria-expanded','true');
    }else{
      full.hidden=true;full.replaceChildren();toggle.textContent='查看完整返回数据';toggle.setAttribute('aria-expanded','false');
    }
  }}},'查看完整返回数据');
  container.replaceChildren(source,el('p',{class:'muted'},'表格中的复杂字段以摘要展示，可查看本次完整返回数据。翻页仅使用已有记录，不会请求供应商后续分页。'),
    el('div',{class:'toolbar-controls'},previous,position,next,toggle),pageContent,full);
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
  const state=el('p',{role:'status','aria-live':'polite',id:'ths-private-status'},'正在检查同花顺连接…');
  const controls=el('div',{id:'ths-private-controls'});
  const results=el('section',{class:'panel ctl-bar',id:'ths-private-results','aria-label':'同花顺查询结果'});
  page.append(el('section',{class:'panel ctl-bar','aria-labelledby':'ths-private-title'},
    el('h2',{id:'ths-private-title'},'同花顺金融数据'),state,controls),results);
  root.replaceChildren(...(header?[header]:[]),page);
  let alive=true,generation=0,queryGeneration=0;
  const current=()=>alive&&page.parentNode===root;
  const say=s=>{if(current())state.textContent=s;};
  const error=r=>errorText(r?.statusCode??r?.status);
  const invalidate=()=>{queryGeneration++;results.replaceChildren();};
  function showUnavailable(){
    invalidate();
    controls.replaceChildren(el('p',{},'同花顺数据暂未启用，原行情服务不受影响。'));
    say('未配置同花顺数据服务。');
  }
  async function refreshCatalog(){
    const job=++generation;invalidate();
    try{
      const status=await api.status();
      if(!current()||job!==generation)return;
      if(status?.ok===false){say(error(status));return;}
      if(!status?.enabled){showUnavailable();return;}
      say('已连接，正在读取接口目录…');controls.replaceChildren();
      const catalog=await api.catalog();
      if(!current()||job!==generation)return;
      if(!Array.isArray(catalog?.endpoints)){say(error(catalog));return;}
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
        if(!r?.ok||!r.result){formStatus.textContent=error(r);return;}
        formStatus.textContent='查询完成。';showResult(results,r.result,r.cached);
      }catch{if(current()&&job===queryGeneration)formStatus.textContent=errorText();}
      finally{if(current()&&job===queryGeneration)submit.disabled=false;}
    }}},el('div',{class:'toolbar-controls','aria-label':'按领域选择接口'},
      el('label',{for:domainSelect.id},'领域'),domainSelect,el('label',{for:endpointSelect.id},'接口'),endpointSelect),parameters,submit,formStatus);
    const quick=el('div',{class:'list-actions','aria-label':'常用接口'},...SHORTCUTS.filter(([,path])=>byPath.has(path)).map(([label,path])=>
      el('button',{type:'button','data-endpoint':path,on:{click:()=>{const e=byPath.get(path);setDomain(e.domain||'其他',path);}}},label)));
    controls.replaceChildren(el('p',{},'来源：'+SOURCE+'。按需查询，不自动扫市场或追加分页。'),
      el('h3',{},'常用数据'),quick,form);
    if(endpoints.length){const e=byPath.get('/api/a-share/prices/snapshot')||endpoints[0];setDomain(e.domain||'其他',e.path);}
    else{submit.disabled=true;formStatus.textContent='本次目录无可用公开接口。';}
    say('已连接 · '+endpoints.length+' 个按需接口。');
  }
  const ready=refreshCatalog();
  return {ready,destroy(){alive=false;generation++;queryGeneration++;results.replaceChildren();controls.replaceChildren();}};
}
