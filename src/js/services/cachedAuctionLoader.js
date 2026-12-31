import { isAuctionStock } from './auctionRatio.js';
import { getBeijingDate, getBeijingClockParts } from '../time.js';

// Only the user's own self-selected codes, two explicit exchange dates. Requests
// go to the existing server cache-only mode, which cannot fetch or write upstream.
// No new timer; the app's existing 30s schedule checker advances bounded work.
export function createCachedAuctionLoader({ fetch, observe, has, onChange = () => {},
  clock = () => new Date(), parallel = 3, codesPerCheck = 20 }) {
  let running = null;
  let target = '', controller = null;
  let attempted = new Map();
  function stop() {
    controller?.abort();
    controller = null;
    target = '';
    attempted = new Map();
  }
  function check(codes, day, dates, verified) {
    const now = clock();
    const i = verified && Array.isArray(dates) ? dates.indexOf(day) : -1;
    if (i < 1) return Promise.resolve(false);
    const previous = dates[i-1], clockParts = getBeijingClockParts(now);
    const minute = clockParts.hour*60 + clockParts.minute;
    if (day === getBeijingDate(now) && minute < 9*60+26) return Promise.resolve(false);
    if (target !== day) {
      stop(); target = day; controller = new AbortController();
    }
    if (running) return running;
    const signal = controller.signal;
    // The first 09:30 point can enter the existing cache only after the
    // pre-open 09:26 check. Give unresolved date pairs one opening-boundary
    // retry at 09:31, then the existing one at 15:20. No per-tick polling.
    const retryPeriod = day !== getBeijingDate(now) || minute >= 15*60+20 ? 2 : minute >= 9*60+31 ? 1 : 0;
    const tasks = [];
    let count = 0;
    for (const code of new Set(codes)) {
      if (!isAuctionStock(code)) continue;
      const keys = [];
      for (const date of [day, previous]) {
        const key = date + ':' + code;
        if (!has(code,date) && (attempted.get(key) ?? -1) < retryPeriod) keys.push({code,date,key});
      }
      if (keys.length) {
        tasks.push(...keys);
        if (++count >= codesPerCheck) break;
      }
    }
    if (!tasks.length) return Promise.resolve(false);
    let cursor=0, changed=false;
    const worker=async () => {
      while (!signal.aborted && cursor<tasks.length) {
        const task=tasks[cursor++];
        attempted.set(task.key,retryPeriod);
        try {
          const data=await fetch(task.code,task.date,signal);
          if (!signal.aborted && observe(data,task.date)) changed=true;
        } catch { /* a miss/error never changes the quote or invents a value */ }
      }
    };
    const work=Promise.all(Array.from({length:Math.min(parallel,tasks.length)},worker))
      .then(() => { if (changed&&!signal.aborted) onChange(); return changed&&!signal.aborted; })
      .finally(() => { if(running===work) running=null; });
    running=work;
    return work;
  }
  return {check,stop};
}
