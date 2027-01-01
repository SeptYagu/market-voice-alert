import { getBeijingDate } from '../time.js';
import { isAuctionStock } from './auctionRatio.js';

const KNOWN='market-ths-owner-known'; // nonsecret convenience flag, not authentication
export function createHithinkPrivateApi({fetchFn=(...args)=>fetch(...args),storage}={}) {
  let store=storage;try{if(store===undefined)store=globalThis.localStorage;}catch{/* optional */}
  let known=false;try{known=store?.getItem(KNOWN)==='1';}catch{/* optional */}
  let auth=false,enabled=false,limits={minIntervalMs:10000},generation=0;
  const listeners=new Set();
  function change(authenticated,available=enabled){
    const changed=auth!==authenticated||enabled!==available;
    if(auth!==authenticated)generation++;
    auth=authenticated;enabled=available;known=authenticated;
    try{if(auth)store?.setItem(KNOWN,'1');else store?.removeItem(KNOWN);}catch{/* optional */}
    if(changed)for(const listener of listeners)listener({authenticated:auth,enabled});
  }
  async function request(path,body) {
    try{
      const response=await fetchFn('/api/hithink/'+path,{method:body===undefined?'GET':'POST',
        credentials:'same-origin',cache:'no-store',headers:body===undefined?{accept:'application/json'}:{'content-type':'application/json',accept:'application/json'},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      const data=await response.json();
      if(response.status===401&&path!=='login')change(false);
      return response.ok?data:{...data,ok:false,statusCode:response.status};
    }catch{return {ok:false,error:'私人同花顺连接不可用'};}
  }
  async function status(){
    const r=await request('status');
    if(r?.enabled===true&&r.limits?.minIntervalMs>0)limits=r.limits;
    change(r?.authenticated===true,r?.enabled===true);
    return r?.enabled!==undefined?r:{enabled:false,authenticated:false};
  }
  async function login(token){
    const r=await request('login',{token});
    if(r?.ok&&r.authenticated)change(true,true);
    return r;
  }
  async function logout(){
    const r=await request('logout',{});
    if(r?.ok||r?.statusCode===401)change(false);return r;
  }
  return {status,login,logout,catalog:()=>request('catalog'),query:(endpoint,params)=>request('query',{endpoint,params}),
    opening:codes=>request('opening',{codes}),authenticated:()=>auth,enabled:()=>enabled,known:()=>known,
    generation:()=>generation,limits:()=>limits,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);}};
}

// One browser memory-only book. No raw official data is put in localStorage,
// public cache, notification/speech, or another endpoint. Clear on logout.
export function createHithinkOpeningDisplay(api,{clock=()=>new Date(),onChange=()=>{}}={}) {
  let rows=new Map(),day=null,lastKey='',lastAt=0,pending=null,failedDay=null,state='idle';
  let requestSeq=0;
  function clear(){requestSeq++;rows=new Map();day=null;lastKey='';lastAt=0;pending=null;failedDay=null;state='idle';onChange();}
  async function refresh(codes,{tradeDay,active=true,force=false}={}){
    if(!api.authenticated()||(!active&&!force))return;
    const valid=[...new Set(codes.filter(isAuctionStock))].slice(0,100).sort();
    if(!valid.length)return;
    const now=clock(),at=now.getTime(),today=getBeijingDate(now);
    const open=Date.parse(today+'T09:15:00+08:00'),match=Date.parse(today+'T09:25:00+08:00'),close=Date.parse(today+'T09:30:00+08:00');
    const phase=tradeDay===today&&at>=open&&at<close?at<match?'live':'final':'outside';
    if(failedDay===today&&phase!=='outside')return;
    const key=tradeDay+'|'+phase+'|'+valid.join(',');
    if(pending)return pending;
    if(!force&&key===lastKey&&(phase==='outside'||at-lastAt<api.limits().minIntervalMs))return;
    lastKey=key;lastAt=at;const seq=++requestSeq,authGeneration=api.generation();
    pending=(async()=>{
      try{
        const reply=await api.opening(valid);
        if(seq!==requestSeq||authGeneration!==api.generation()||!api.authenticated())return;
        const r=reply?.result;
        if(reply?.ok&&r&&Array.isArray(r.items)){
          // Server verifies day/previous exchange session; a mismatching
          // browser day must not be attached to today's displayed value.
          if(r.tradeDate!==tradeDay){rows.clear();day=null;state='calendar-unverified';onChange();return;}
          day=r.tradeDate;rows=new Map(r.items.filter(x=>valid.includes(x.code)&&(!x.day||x.day===day)).map(x=>[x.code,x]));
          state=r.state;
          if([401,403,429].includes(r.issue?.status)||[2001,2002,2003,2004,4001].includes(r.issue?.code))failedDay=today;
        }else{state='provider-unavailable';if(!api.authenticated())clear();}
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
