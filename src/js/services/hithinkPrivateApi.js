import { getBeijingDate } from '../time.js';
import { isAuctionStock } from './auctionRatio.js';

// Same-origin application data service; no owner identity or token.
export function createHithinkPrivateApi({fetchFn=(...args)=>fetch(...args)}={}) {
  let enabled=false,generation=0,statusPending=null;
  const listeners=new Set();
  function change(available){
    if(enabled===available)return;
    enabled=available;generation++;
    for(const listener of listeners)listener({enabled});
  }
  async function request(path,body) {
    try{
      const response=await fetchFn('/api/hithink/'+path,{method:body===undefined?'GET':'POST',
        cache:'no-store',headers:body===undefined?{accept:'application/json'}:{'content-type':'application/json',accept:'application/json'},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      const data=await response.json();
      return response.ok?data:{...data,ok:false,statusCode:response.status};
    }catch{return {ok:false,error:'同花顺数据暂不可用'};}
  }
  function status(){
    if(statusPending)return statusPending;
    statusPending=(async()=>{
      const r=await request('status');change(r?.enabled===true);
      return r?.enabled!==undefined?r:{enabled:false};
    })().finally(()=>{statusPending=null;});
    return statusPending;
  }
  return {status,catalog:()=>request('catalog'),query:(endpoint,params)=>request('query',{endpoint,params}),
    opening:codes=>request('opening',{codes}),enabled:()=>enabled,
    generation:()=>generation,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);}};
}

// One browser memory-only book: clear if the source is unavailable.
export function createHithinkOpeningDisplay(api,{clock=()=>new Date(),onChange=()=>{}}={}) {
  let rows=new Map(),day=null,lastKey='',lastAt=0,pending=null,failedDay=null,state='idle';
  let requestSeq=0;
  function clear(){requestSeq++;rows=new Map();day=null;lastKey='';lastAt=0;pending=null;failedDay=null;state='idle';onChange();}
  async function refresh(codes,{tradeDay,active=true,force=false}={}){
    if(!api.enabled()||(!active&&!force))return;
    const valid=[...new Set(codes.filter(isAuctionStock))].slice(0,100).sort();
    if(!valid.length)return;
    const now=clock(),at=now.getTime(),today=getBeijingDate(now);
    const open=Date.parse(today+'T09:15:00+08:00'),match=Date.parse(today+'T09:25:00+08:00'),close=Date.parse(today+'T09:30:00+08:00');
    const phase=tradeDay===today&&at>=open&&at<close?at<match?'live':'final':'outside';
    if(failedDay===today&&phase!=='outside')return;
    const key=tradeDay+'|'+phase+'|'+valid.join(',');
    if(pending)return pending;
    if(!force&&key===lastKey&&(phase==='outside'||at-lastAt<1000))return;
    lastKey=key;lastAt=at;const seq=++requestSeq,sourceGeneration=api.generation();
    pending=(async()=>{
      try{
        const reply=await api.opening(valid);
        if(seq!==requestSeq||sourceGeneration!==api.generation()||!api.enabled())return;
        const r=reply?.result;
        if(reply?.ok&&r&&Array.isArray(r.items)){
          // Server verifies day/previous exchange session; a mismatching
          // browser day must not be attached to today's displayed value.
          if(r.tradeDate!==tradeDay){rows.clear();day=null;state='calendar-unverified';onChange();return;}
          day=r.tradeDate;rows=new Map(r.items.filter(x=>valid.includes(x.code)&&(!x.day||x.day===day)).map(x=>[x.code,x]));
          state=r.state;
          if([401,403].includes(r.issue?.status)||[2001,2002,2003,2004].includes(r.issue?.code)||['daily limit reached','daily request budget stopped'].includes(r.issue?.kind))failedDay=today;
        }else{state='provider-unavailable';if(!api.enabled())clear();}
        onChange();
      }finally{if(seq===requestSeq)pending=null;}
    })();
    return pending;
  }
  return {refresh,clear,lookup:(code,wantedDay)=>{
      const row=day===wantedDay?rows.get(code)??null:null;
      if(row?.phase==='hithink-indicative'){
        const at=clock().getTime(),today=getBeijingDate(new Date(at));
        if(day!==today||at>=Date.parse(day+'T09:25:00+08:00')||at-row.receivedAt>65000)return null;
      }
      return row;
    },failed:()=>state==='provider-unavailable'||state==='calendar-unverified',
    state:()=>state,hasAttempted:()=>state!=='idle'};
}
