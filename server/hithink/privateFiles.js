import { access, realpath, lstat, link, unlink, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO=fileURLToPath(new URL('../../',import.meta.url));
function inside(file,dir){const r=relative(dir,file);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+(process.platform==='win32'?'\\':'/')));}
export async function validatePrivateOutput(target) {
  if(typeof target!=='string'||!isAbsolute(target))throw new Error('Use an absolute output path in an existing private directory.');
  const file=resolve(target),parent=dirname(file);
  const st=await lstat(parent);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Private output parent must be a real directory.');
  const real=await realpath(parent);
  if(process.platform!=='win32'&&real!==parent)throw new Error('Private output cannot traverse a symbolic link.');
  if(process.env.MARKET_VOICE_CACHE_ROOT){
    let cache=resolve(process.env.MARKET_VOICE_CACHE_ROOT);
    try{cache=await realpath(cache);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(inside(real,cache))throw new Error('Do not store licensed data inside shared market cache.');
  }
  if(inside(real,await realpath(REPO)))throw new Error('Do not store financial responses inside the project.');
  // Do not put licensed data into another Git checkout, including worktrees.
  for(let p=real;;p=dirname(p)){
    let git=false;
    try{await access(join(p,'.git'));git=true;}catch(e){if(e.code!=='ENOENT'&&e.code!=='ENOTDIR')throw new Error('Unverified output parent.');}
    if(git)throw new Error('Private outputs must be outside Git.');
    if(dirname(p)===p)break;
  }
  if(process.platform!=='win32'&&((st.mode&0o077)!==0||(typeof process.getuid==='function'&&st.uid!==process.getuid())))throw new Error('Private directory must belong to you and have permissions 0700.');
  try{await lstat(file);throw new Error('Output already exists; no replacement.');}catch(e){if(e.code!=='ENOENT')throw e;}
  return file;
}
export async function writePrivateFile(target,contents) {
  const file=await validatePrivateOutput(target),temp=file+'.partial-'+randomUUID();
  try{
    await writeFile(temp,contents,{flag:'wx',mode:0o600});
    await link(temp,file);
  }finally{await unlink(temp).catch(()=>{});}
  return file;
}
export async function readPrivateJson(path,{maxBytes=64*1024*1024}={}) {
  const st=await lstat(path);
  if(!st.isFile()||st.isSymbolicLink()||st.size>maxBytes||(process.platform!=='win32'&&((st.mode&0o077)!==0||(typeof process.getuid==='function'&&st.uid!==process.getuid()))))throw new Error('Input must be a bounded private regular file (0600).');
  const raw=await readFile(path,'utf8');
  try{return JSON.parse(raw);}catch{throw new Error('Invalid private JSON input.');}
}
