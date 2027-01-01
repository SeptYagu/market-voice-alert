// Local, offline report. Escape all provider-provided content; no external
// scripts, no raw credential, and no public route.
import { THS_SOURCE } from './client.js';
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const display=v=>v===null||v===undefined?'—':typeof v==='object'?JSON.stringify(v):String(v);
function table(rows,title) {
  if(!Array.isArray(rows))return '';
  if(!rows.length)return `<section><h2>${esc(title)}</h2><p>合法空结果或无记录；不是零值。</p></section>`;
  const fields=[...new Set(rows.flatMap(r=>r&&typeof r==='object'&&!Array.isArray(r)?Object.keys(r):['value']))];
  const body=rows.map(r=>`<tr>${fields.map(k=>`<td>${esc(display(r&&typeof r==='object'&&!Array.isArray(r)?r[k]:k==='value'?r:null))}</td>`).join('')}</tr>`).join('');
  return `<section><h2>${esc(title)}（${rows.length} 行）</h2><div class="scroll"><table><thead><tr>${fields.map(k=>`<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div></section>`;
}
export function renderPrivateReport(result) {
  const data=result?.data??result;
  const sections=Object.entries(data??{}).filter(([,v])=>Array.isArray(v));
  const scalars=Object.fromEntries(Object.entries(data??{}).filter(([,v])=>!Array.isArray(v)));
  const provider=result?.provider??THS_SOURCE;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>同花顺 · 私人数据研究</title><style>body{margin:0;padding:24px;background:#f1ede6;color:#302c25;font:15px/1.6 system-ui,sans-serif}main{max-width:1400px;margin:auto}h1{font-size:24px}h2{font-size:18px}section{padding:16px;background:#fffaf3;border:1px solid #d8cdbb;border-radius:9px;margin:16px 0}.meta{color:#675b4c}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:7px 10px;border-bottom:1px solid #e6ded0;text-align:left;max-width:360px;overflow-wrap:anywhere;vertical-align:top}th{background:#e9dfd0;position:sticky;top:0}.scroll{overflow:auto;max-height:70vh}pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#675b4c}@media(max-width:600px){body{padding:10px}section{padding:10px}}</style></head><body><main>
<h1>同花顺金融数据 · 私人研究</h1><p class="meta">来源：${esc(provider)}；${esc(result?.endpoint??result?.kind??'本地资料')}。仅本地授权研究；接收时刻不是逐证券交易时刻；空值不补零。竞价供应方量比不代表已证实的昨日开盘分母。</p>
<section><h2>数据口径</h2><pre>${esc(JSON.stringify({receivedAt:result?.receivedAt??null,query:result?.query??null,...scalars},null,2))}</pre></section>
${sections.map(([key,rows])=>table(rows,key)).join('')}
<small>本地离线报告，不连接行情服务器，不发送、交易或再发布数据。合成测试资料不是真实行情。</small></main></body></html>`;
}
