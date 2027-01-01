import { createHithinkClient, HithinkError, listHithinkContracts, describeHithinkContract, hithinkCatalogProvenance, prepareHithinkRequest } from '../server/hithink/client.js';
import { validatePrivateOutput, writePrivateFile, readPrivateJson } from '../server/hithink/privateFiles.js';
import { renderPrivateReport } from '../server/hithink/report.js';
import { captureHithinkOpening, archiveQualifiedCapture } from '../server/hithink/openingCapture.js';
import { runDailyResearch } from '../server/hithink/research.js';
import { normalizeHithinkPriceSnapshot, normalizeHithinkHistory, normalizeHithinkCalendar, normalizeHithinkPool, normalizeHithinkDragonTiger, normalizeHithinkAuctionObservation, normalizeHithinkMetadata, normalizeHithinkDerivativeIntraday, normalizeHithinkDerivativeSchedule, evaluateHithinkDailyReplacement } from '../server/hithink/adapters.js';

const usage=`Private, operator-run research only:
  npm run ths:data -- list [--domain a-share] [--include-client-only]
  npm run ths:data -- describe /api/a-share/auction/snapshot
  npm run ths:data -- plan /api/... --arg thscode=600519.SH
  npm run ths:data -- query /api/... --arg key=value --out /absolute/private/result.json
  npm run ths:data -- dump /api/dump/market-dumps/daily-k/download-url --out /absolute/private/file.parquet
  npm run ths:data -- capture-opening --input /private/session-config.json --out /private/observations.json
  npm run ths:data -- opening-archive --input /private/capture-and-evidence.json --out /private/YYYY-MM-DD.json
  npm run ths:data -- normalize --input /private/result.json --context /private/context.json --out /private/normalized.json
  npm run ths:data -- compare-daily --input /private/normalized-and-legacy.json --out /private/acceptance.json
  npm run ths:data -- report --input /private/result.json --out /private/report.html
  npm run ths:data -- backtest --input /private/research-config.json --out /private/result.json
Credentials only from HITHINK_FINANCE_API_KEY (trusted host Secret); query/dump require actual account HITHINK_FINANCE_DAILY_LIMIT and HITHINK_FINANCE_MIN_INTERVAL_MS and verified HITHINK_PRIVATE_DATA_RIGHTS_REF. No default API key, anonymous proxy, automatic retry, live production attachment or trading. Outputs must be in an existing user-private directory outside Git.`;
function parse(argv){
  const [command='help',...rest]=argv;let path=null;const opts={},params={};
  for(let i=0;i<rest.length;i++){
    const v=rest[i];
    if(v==='--include-client-only'){opts['include-client-only']=true;continue;}
    if(['--domain','--arg','--out','--input','--context'].includes(v)){
      const value=rest[++i];if(!value||value.startsWith('--'))throw new Error('Missing option value');
      if(v==='--arg'){
        const k=value.indexOf('=');if(k<1||Object.hasOwn(params,value.slice(0,k)))throw new Error('Invalid or duplicate parameter');
        Object.defineProperty(params,value.slice(0,k),{value:value.slice(k+1),enumerable:true});
      }else{
        const key=v.slice(2);if(Object.hasOwn(opts,key))throw new Error('Duplicate option');opts[key]=value;
      }
      continue;
    }
    if(path||v.startsWith('-'))throw new Error('Unknown command argument');
    path=v;
  }
  return {command,path,opts,params};
}
function privateClient(){
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(process.env.HITHINK_PRIVATE_DATA_RIGHTS_REF??''))throw new Error('Confirm account/private-analysis data rights first.');
  return createHithinkClient({apiKey:process.env.HITHINK_FINANCE_API_KEY,
    maxRequestsPerDay:Number(process.env.HITHINK_FINANCE_DAILY_LIMIT),minIntervalMs:Number(process.env.HITHINK_FINANCE_MIN_INTERVAL_MS)});
}
function normalized(result,context){
  const p=result.endpoint;
  if(/^\/api\/meta\/tickers\/(list|search)$/.test(p))return normalizeHithinkMetadata(result);
  if(/^\/api\/(futures|options)\/prices\/intraday$/.test(p))return normalizeHithinkDerivativeIntraday(result,context);
  if(/^\/api\/(futures|options)\/calendar\/(session-timeline|trading-schedule)$/.test(p))return normalizeHithinkDerivativeSchedule(result);
  if(p==='/api/a-share/auction/snapshot')return normalizeHithinkAuctionObservation(result,context);
  if(p==='/api/a-share/calendar/trading-days')return normalizeHithinkCalendar(result,context.knownDates);
  if(p==='/api/a-share/special-data/dragon-tiger-list')return normalizeHithinkDragonTiger(result);
  if(/\/special-data\/limit-(up|down|break)-pool$/.test(p))return normalizeHithinkPool(result);
  if(/\/(prices|market)\/snapshot$/.test(p))return normalizeHithinkPriceSnapshot(result,context.identities);
  if(/\/(prices|market)\/(historical(?:-batch)?|daily)$/.test(p))return normalizeHithinkHistory(result,context);
  throw new Error('Raw contract is discoverable and queryable; no normalized adapter for this endpoint.');
}
async function main(){
  const {command,path,opts,params}=parse(process.argv.slice(2));
  if(command==='help'||command==='--help'){console.log(usage);return;}
  if(command==='list'){
    const endpoints=listHithinkContracts({domain:opts.domain,includeClientOnly:opts['include-client-only']});
    console.log(JSON.stringify({...hithinkCatalogProvenance(),count:endpoints.length,endpoints:endpoints.map(({path,domain,title,access})=>({path,domain,title,access}))},null,2));return;
  }
  if(command==='describe'){
    const contract=describeHithinkContract(path);if(!contract)throw new Error('Unknown contract');console.log(JSON.stringify(contract,null,2));return;
  }
  if(command==='plan'){
    const req=prepareHithinkRequest(path,params);
    console.log(JSON.stringify({provider:'同花顺金融数据',endpoint:req.contract.path,method:'GET',params:req.params,access:req.contract.access,liveRequest:false}));return;
  }
  if(!['query','dump','capture-opening','opening-archive','normalize','compare-daily','report','backtest'].includes(command))throw new Error('Unknown command');
  const out=await validatePrivateOutput(opts.out);
  if(command==='query'||command==='dump'){
    // Prepare/allowlist BEFORE looking for credentials; never log auth values,
    // signed URLs, raw upstream response/error or market payload to stdout.
    prepareHithinkRequest(path,params);
    const client=privateClient();
    if(command==='dump'){
      if(Object.keys(params).length)throw new Error('Dump has no query parameters');
      const result=await client.downloadDump(path,out);
      console.log(JSON.stringify({saved:true,endpoint:result.endpoint,bytes:result.bytes,requestId:result.requestId}));return;
    }
    const result=await client.query(path,params);
    await writePrivateFile(out,JSON.stringify({...result,privateAnalysisRightsRef:process.env.HITHINK_PRIVATE_DATA_RIGHTS_REF})+'\n');
    console.log(JSON.stringify({saved:true,endpoint:result.endpoint,requestId:result.requestId,receivedAt:result.receivedAt}));return;
  }
  const input=await readPrivateJson(opts.input);
  if(command==='capture-opening'){
    const client=privateClient();
    const capture=await captureHithinkOpening(client,input);
    await writePrivateFile(out,JSON.stringify({...capture,privateAnalysisRightsRef:process.env.HITHINK_PRIVATE_DATA_RIGHTS_REF})+'\n');
  }else if(command==='opening-archive'){
    await writePrivateFile(out,JSON.stringify(archiveQualifiedCapture(input))+'\n');
  }else if(command==='normalize'){
    const context=opts.context?await readPrivateJson(opts.context):{};
    await writePrivateFile(out,JSON.stringify(normalized(input,context))+'\n');
  }else if(command==='compare-daily'){
    await writePrivateFile(out,JSON.stringify(evaluateHithinkDailyReplacement(input.normalized,input.context))+'\n');
  }else if(command==='report'){
    await writePrivateFile(out,renderPrivateReport(input));
  }else if(command==='backtest'){
    // Allow only declarative rule files in CLI; no execution of input code.
    if(Object.hasOwn(input,'signal'))throw new Error('Use declarative rules');
    await writePrivateFile(out,JSON.stringify(runDailyResearch(input))+'\n');
  }
  console.log(JSON.stringify({saved:true,command}));
}
try{await main();}catch(error){
  if(error instanceof HithinkError)console.error(JSON.stringify({error:error.kind,status:error.status,code:error.code,requestId:error.requestId}));
  else console.error('Private THS operation failed: '+(error?.message??'invalid input').replace(/[\r\n]/g,' ').slice(0,220));
  process.exitCode=1;
}
