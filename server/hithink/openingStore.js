import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validatePrivateOutput, readPrivateJson, writePrivateFile } from './privateFiles.js';
import { THS_SOURCE } from './client.js';

const id=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const date=/^\d{4}-\d{2}-\d{2}$/;
const code=/^\d{6}\.(SH|SZ|BJ)$/;
const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const finite=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
function compact(row,rightsRef){
  if(!row||row.stage!=='final'||!date.test(row.tradeDate??'')||!code.test(row.thscode??'')||
    !positive(row.price)||!positive(row.volume)||!positive(row.amount)||!Number.isSafeInteger(row.receivedAt)||
    row.receivedAt<Date.parse(row.tradeDate+'T09:25:00+08:00')||row.receivedAt>=Date.parse(row.tradeDate+'T09:30:00+08:00')||
    !Number.isSafeInteger(row.assembledAt)||row.assembledAt>=Date.parse(row.tradeDate+'T09:30:00+08:00')||
    row.assembledAt<Date.parse(row.tradeDate+'T09:25:00+08:00'))throw new Error('invalid private opening record');
  const [ticker,market]=row.thscode.split('.');
  return {schemaVersion:1,provider:THS_SOURCE,rightsRef,code:market.toLowerCase()+ticker,thscode:row.thscode,
    stage:'final',tradeDate:row.tradeDate,price:row.price,volume:row.volume,amount:row.amount,
    providerVolumeRatio:finite(row.providerVolumeRatio),providerYesterdayRatioPercent:finite(row.providerYesterdayRatioPercent),
    receivedAt:row.receivedAt,assembledAt:row.assembledAt,volumeUnit:null,actualTradeDateVerified:false,actualTotalVerified:false};
}
const equal=(a,b)=>a.price===b.price&&a.volume===b.volume&&a.amount===b.amount;
export function createHithinkOpeningStore({directory,rightsRef}={}){
  if(typeof directory!=='string'||!isAbsolute(directory)||!id.test(rightsRef??''))throw new Error('private archive source reference and absolute directory required');
  let checked=false;
  const pathFor=(day,thscode,conflict=false)=>{
    if(!date.test(day??'')||!code.test(thscode??''))throw new Error('invalid archive identity');
    return join(directory,day+'.'+thscode+(conflict?'.conflict':'')+'.json');
  };
  async function check(){
    if(!checked){await validatePrivateOutput(join(directory,'.verify-'+randomUUID()));checked=true;}
  }
  async function read(day,thscode,conflict=false){
    await check();
    let record;
    try{record=await readPrivateJson(pathFor(day,thscode,conflict),{maxBytes:16384});}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
    if(record?.schemaVersion!==1||record.provider!==THS_SOURCE||record.rightsRef!==rightsRef||
        record.tradeDate!==day||record.thscode!==thscode)throw new Error('private archive provenance mismatch');
    return compact(record,rightsRef);
  }
  async function save(raw){
    const row=compact(raw,rightsRef);
    const old=await read(row.tradeDate,row.thscode);
    if(!old){
      try{await writePrivateFile(pathFor(row.tradeDate,row.thscode),JSON.stringify(row)+'\n');return;}
      catch(e){
        // Concurrent application requests are normally coalesced. If another writer
        // won the exclusive target, read the saved record and compare safely.
        if(!/already exists|EEXIST/.test(String(e?.message)))throw e;
        return save(raw);
      }
    }
    if(equal(old,row)||await read(row.tradeDate,row.thscode,true))return;
    try{await writePrivateFile(pathFor(row.tradeDate,row.thscode,true),JSON.stringify(row)+'\n');}
    catch(e){if(!/already exists|EEXIST/.test(String(e?.message)))throw e;}
  }
  async function load(day,thscodes){
    const observations=[];
    for(const thscode of thscodes){
      const first=await read(day,thscode);
      if(first)observations.push({tradeDate:day,stage:'final',items:[first]});
      const conflict=await read(day,thscode,true);
      if(conflict)observations.push({tradeDate:day,stage:'final',items:[conflict]});
    }
    return observations;
  }
  return {save,load};
}
