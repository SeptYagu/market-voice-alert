import { getBeijingDate } from '../time.js';
import { isAuctionStock } from './auctionRatio.js';
import { formatAmount } from '../format.js';

const source='同花顺金融数据 API';
const good=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const groups=[['limitUp','limit-up-pool'],['broken','limit-break-pool']];
function parsePool(reply,kind,day){
  const r=reply?.result,d=r?.data;
  if(!reply?.ok||r?.provider!==source||r.query?.date_ms!==String(Date.parse(day+'T00:00:00+08:00'))||!Array.isArray(d?.item)||
    r.endpoint!=='/api/a-share/special-data/'+groups.find(x=>x[0]===kind)?.[1]||d.pagination?.page!==1)return [];
  const seen=new Set(),out=[];
  for(const row of d.item){
    const m=/^(\d{6})\.(SH|SZ|BJ)$/.exec(row?.thscode??'');if(!m)continue;
    const code=m[2].toLowerCase()+m[1];if(!isAuctionStock(code)||seen.has(code))continue;seen.add(code);
    out.push({code,kind,day,count:kind==='limitUp'&&good(row.continue_day_cnt)&&Number.isInteger(row.continue_day_cnt)?row.continue_day_cnt:null,
      breakCount:kind==='broken'&&good(row.open_times)&&Number.isInteger(row.open_times)?row.open_times:null,
      amount:kind==='broken'&&good(row.turnover)?row.turnover:null,cause:kind==='limitUp'&&typeof row.limit_up_reason==='string'?row.limit_up_reason:null});
  }
  return out;
}
export function boardFieldMigration(old,row){
  if(!old||!row||old.code!==row.code||old.source!==('aktools-'+row.kind))return [];
  const selected=[];
  for(const [key,oldKey] of [['count','limitUpCount'],['breakCount','breakCount'],['amount','amount']]){
    const v=row[key];if(!good(v))continue;
    const prior=old[oldKey];
    selected.push({key,oldKey,value:v,eligible:prior===null||prior===undefined||good(prior)&&Math.abs(v-prior)<(key==='amount'?0.01:1e-9)});
  }
  if(row.cause)selected.push({key:'cause',value:row.cause,eligible:true});
  return selected;
}
export function createHithinkBoardDisplay(api,{clock=()=>new Date(),onChange=()=>{}}={}){
  const byDate=new Map(),attempted=new Set(),decorated=new Map();
  let pending=false,generation=0;
  function restore(){
    for(const [cell,prior] of decorated){
      if(cell.isConnected){
        if(cell.title===prior.appliedTitle)cell.title=prior.title;
        if(cell.textContent===prior.appliedText)cell.textContent=prior.text;
      }
    }
    decorated.clear();
  }
  function clear(){generation++;pending=false;byDate.clear();attempted.clear();restore();}
  function label(cell,title,text){
    if(!cell)return;
    const prior={title:cell.title,text:cell.textContent,appliedTitle:title,appliedText:text??cell.textContent};
    decorated.set(cell,prior);cell.title=title;if(text!==undefined)cell.textContent=text;
  }
  function decorate(root,day,oldItems){
    restore();
    if(!root||!api.authenticated()||!byDate.has(day))return;
    const map=byDate.get(day),oldMap=new Map(oldItems.map(x=>[x.code,x]));
    for(const tr of root.querySelectorAll('tr[data-code]')){
      const code=tr.dataset.code,old=oldMap.get(code);
      // Two pools may overlap only if source classification is inconsistent;
      // match old pool identity, never use a contradictory row.
      const row=map.get(code+'|'+String(old?.source??'').replace('aktools-',''));
      for(const item of boardFieldMigration(old,row)){
        if(item.key==='cause'){
          const cell=tr.querySelector('[data-field="reason"]');
          if(cell)label(cell,cell.title+'；'+source+' 涨停原因（非龙虎榜上榜原因）：'+item.value);
          continue;
        }
        const field=item.key==='breakCount'?'break':item.key;
        const cell=tr.querySelector('[data-field="'+field+'"]');
        if(!cell)continue;
        const value=item.key==='count'?item.value+' 板':item.key==='amount'?formatAmount(item.value):String(item.value);
        // The original complete pool still drives sorting and grouping.
        if(item.eligible)label(cell,source+' 同交易日同池字段：'+value+'；原池排序口径保留',value);
        else label(cell,source+' 候选 '+value+'（与原字段不同，待核，保留旧值）');
      }
    }
  }
  async function refresh(day,verifiedDates,oldItems){
    if(!api.authenticated()||pending||attempted.has(day)||!datePattern.test(day??'')||!verifiedDates.includes(day)||!oldItems.length)return;
    const at=clock().getTime(),today=getBeijingDate(new Date(at));
    // No new automatic holiday research or live mixed-time board overlays.
    if(!verifiedDates.includes(today)||day>today||(day===today&&at<Date.parse(day+'T15:05:00+08:00')))return;
    pending=true;attempted.add(day);const seq=generation,authGen=api.generation(),rows=[];
    try{
      for(const [kind,path] of groups){
        const r=await api.query('/api/a-share/special-data/'+path,{date_ms:String(Date.parse(day+'T00:00:00+08:00')),page:1,size:200});
        if(seq!==generation||authGen!==api.generation()||!api.authenticated())return;
        if(!r?.ok){if(r?.statusCode===429||r?.statusCode===401||r?.statusCode===403)break;continue;}
        rows.push(...parsePool(r,kind,day));
      }
      if(seq===generation&&api.authenticated()){
        const map=new Map(rows.map(r=>[r.code+'|'+r.kind,r]));
        byDate.set(day,map);while(byDate.size>5)byDate.delete(byDate.keys().next().value);
        onChange(day);
      }
    }catch{/* unverified provider response: leave existing board untouched */}
    finally{if(seq===generation)pending=false;}
  }
  return {refresh,decorate,clear};
}
