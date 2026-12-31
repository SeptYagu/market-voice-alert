// A user-selected read-only directory supplies licensed daily archives locally.
// No extra timers: the app invokes poll() from its existing schedule checker.
const MAX_BYTES = 16 * 1024 * 1024;
const DB = 'market-private-auction-directory';
async function storedHandle(action, handle) {
  if (!globalThis.indexedDB) return null;
  const db = await new Promise((resolve,reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('selection');
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction('selection', action === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('selection');
      const req = action === 'get' ? store.get('folder') : store.put(handle,'folder');
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function readAuctionFile(file) {
  if (!file || file.size > MAX_BYTES || typeof file.text !== 'function') throw new Error('竞价日档案格式错误或文件过大');
  return JSON.parse(await file.text());
}

export function createAuctionDirectory(book, {
  picker = options => globalThis.showDirectoryPicker(options),
  loadHandle = () => storedHandle('get'),
  saveHandle = handle => storedHandle('put', handle),
  clock = () => new Date(),
  onStatus = () => {}
} = {}) {
  let handle = null;
  let restored = false;
  let pending = null;
  let lastDay = null, lastPrior = null, lastAt = 0;
  const fingerprints = new Map();
  async function restore() {
    if (restored) return;
    restored = true;
    try { handle = await loadHandle() || null; } catch { /* unavailable on this browser */ }
  }
  async function attach() {
    await restore();
    let selected = handle;
    // Explicit user gesture only. Never prompt automatically on page load.
    if (!selected) selected = await picker({ id:'private-auction', mode:'read' });
    const permission = await selected.queryPermission({mode:'read'});
    if (permission !== 'granted' && await selected.requestPermission({mode:'read'}) !== 'granted') {
      throw new Error('需要读取已获许可的私人竞价档案目录');
    }
    handle = selected;
    fingerprints.clear();
    lastDay = null; lastPrior = null; lastAt = 0;
    try { await saveHandle(handle); } catch { /* session still works; persistence unavailable */ }
    onStatus('已连接私人竞价档案目录');
  }
  async function readDay(day, docs, observed) {
    if (!day) return;
    for (const suffix of ['.json','.reference.json']) {
      const name = day + suffix;
      let file;
      try { file = await (await handle.getFileHandle(name)).getFile(); }
      catch (error) { if (error?.name === 'NotFoundError') continue; throw error; }
      const mark = String(file.lastModified) + ':' + file.size;
      if (fingerprints.get(name) === mark) continue;
      const data = await readAuctionFile(file);
      if (data.tradeDate !== day) throw new Error('竞价文件名与数据交易日不符');
      docs.push(data); observed.set(name, mark);
    }
  }
  async function poll(day, { force = false, previousTradingDay = null } = {}) {
    await restore();
    if (!handle || !day) return false;
    if (pending) return pending;
    const now = clock();
    const verifiedPrior=typeof previousTradingDay==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(previousTradingDay)&&previousTradingDay<day?previousTradingDay:null;
    if (!force && lastDay === day && lastPrior===verifiedPrior && now.getTime()-lastAt < 60000) return false;
    lastDay = day; lastPrior=verifiedPrior; lastAt = now.getTime();
    pending = (async () => {
      if (await handle.queryPermission({mode:'read'}) !== 'granted') {
        onStatus('竞价目录需要重新授权读取');
        return false;
      }
      const docs = [], observed = new Map();
      await readDay(day,docs,observed);
      // A verified exchange-calendar predecessor is known before today's
      // archive arrives; read exactly that one licensed file. Otherwise use
      // the explicit recorded predecessor, never a weekday guess.
      const prior = verifiedPrior || docs.find(d => d.tradeDate === day)?.previousTradingDate || book.previousDay(day);
      if (prior && typeof prior === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prior) && prior < day) {
        await readDay(prior,docs,observed);
      }
      const changed = book.importFiles(docs, now);
      for (const [name,mark] of observed) fingerprints.set(name,mark);
      return changed;
    })().catch(() => { onStatus('私人竞价档案读取失败或内容冲突，原有效记录保留'); return false; })
      .finally(() => { pending = null; });
    return pending;
  }
  async function importSelected(files) {
    const docs = await Promise.all(Array.from(files || [], readAuctionFile));
    return book.importFiles(docs, clock());
  }
  async function clear() {
    if (pending) await pending;
    handle = null;
    restored = true;
    fingerprints.clear();
    lastDay = null; lastPrior = null; lastAt = 0;
    book.clear();
    try { await saveHandle(null); } catch { /* this session remains cleared */ }
    onStatus('已清除本页竞价资料连接');
  }
  return { restore, attach, poll, importSelected, clear };
}
