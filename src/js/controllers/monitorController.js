import { getBeijingDate } from '../time.js';
import { createRequestScope } from '../services/requestScope.js';

export function createMonitorController({ getState, fetchQuotes, fetchKline, storage, onRemove = () => {},
  onQuotes = () => {}, onRefresh = () => {}, onStatus = () => {}, clock = () => new Date(), timers = globalThis,
  selectScheduledRequest = codes => ({codes}), fetchOpeningQuotes = null, onOpeningQuotes = () => {} }) {
  const scope = createRequestScope();
  const preloadScope = createRequestScope();
  let preloadTimer = null;
  let timer = null;
  let interval = null;
  let checker = null;
  let lifecycle = 0;
  let inFlight = false;
  let openingDeniedDay = null;
  function getRefreshCodes() {
    const state = getState();
    const codes = new Set([...(state.watchList || []), ...(state.subscribed || [])]);
    for (const c of state.limitUp?.expandedCodes || []) codes.add(c);
    for (const c of state.expandedCodes || []) codes.add(c);
    for (const c of state.momentum?.expandedCodes || []) codes.add(c);
    if (state.limitUp?.selectedDate === getBeijingDate(clock())) {
      for (const item of state.limitUp.items || []) if (item?.code) codes.add(item.code);
    }
    for (const item of state.momentum?.items || []) if (item?.code) codes.add(item.code);
    return [...codes];
  }
  function markFailed(state, codes, currentCodes = new Set(getRefreshCodes())) {
    state.failedCodes = codes.filter(code => currentCodes.has(code));
    for (const code of state.failedCodes) {
      const old = state.quotes.get(code);
      if (old) state.quotes.set(code, { ...old, stale: true });
    }
  }
  async function refresh({ forced = true, scheduled = false } = {}) {
    if (inFlight && !forced) return;
    const allCodes = getRefreshCodes();
    const plan = scheduled ? selectScheduledRequest(allCodes) : {codes:allCodes};
    const codes = plan.codes;
    if (!codes.length || (plan.openingOnly && inFlight)) return;
    if(plan.openingOnly && openingDeniedDay===getBeijingDate(clock())) {
      onOpeningQuotes([]); // Expire any old indicative preview, but do not re-request.
      return;
    }
    inFlight = true;
    const token = scope.begin();
    // A newly allowed pre-open poll only observes the existing self-selected
    // Tencent quote. Do not feed virtual prices to existing alert/voice/chart
    // pipelines or request non-A/non-watch symbols in this newly enabled phase.
    if(plan.openingOnly && fetchOpeningQuotes) {
      try {
        const quotes=await fetchOpeningQuotes(codes,{signal:token.signal,openingCodes:codes});
        if(scope.isCurrent(token))onOpeningQuotes(quotes || []);
      } catch (error) {
        if(scope.isCurrent(token)) {
          const code=/^HTTP (401|403|407|412|429|451)$/.exec(String(error?.message||''))?.[1];
          if(code)openingDeniedDay=getBeijingDate(clock());
          onOpeningQuotes([],code||null);
        }
      }
      finally { if(scope.isCurrent(token))inFlight=false; }
      return;
    }
    const state = getState();
    state.loading = true;
    state.error = null;
    onStatus();
    let received = false;
    try {
      const res = await fetchQuotes(codes, { signal: token.signal, openingCodes:state.watchList || [] });
      received = true;
      if (!scope.isCurrent(token)) return;
      const quotes = (res && res.quotes) || [];
      const failedCodes = (res && res.failedCodes) || [];
      const currentCodes = new Set(getRefreshCodes());
      const asOf = clock();
      for (const quote of quotes) {
        if (currentCodes.has(quote.code)) {
          quote.stale = false;
          quote.lastEffectiveTime = asOf;
          state.quotes.set(quote.code, quote);
        }
      }
      if (quotes.length || failedCodes.length) {
        markFailed(state, failedCodes, currentCodes);
        // "更新于" must mean "every requested code is current". A partial batch keeps
        // the previous success time and the missing rows stay flagged as stale, so an
        // old price can never masquerade as a fresh one.
        if (quotes.length) state.lastEffectiveAt = asOf;
        if (quotes.length && !failedCodes.length) state.lastUpdate = asOf;
        onQuotes();
      }
    } catch (error) {
      if (scope.isCurrent(token) && error.name !== 'AbortError') {
        state.error = error.message || String(error);
        if (!received) markFailed(state, codes);
      }
    } finally {
      if (scope.isCurrent(token)) {
        inFlight = false;
        state.loading = false;
        onRefresh();
        onStatus();
      }
    }
  }
  function stopTimer() {
    if (timer !== null) timers.clearInterval(timer);
    timer = null;
    interval = null;
  }
  function applySchedule(allowed, visible = true, { immediate = false, openingOnly = false } = {}) {
    const state = getState();
    const wasPaused = state.autoRefreshPausedBySchedule;
    state.autoRefreshPausedBySchedule = !!state.autoRefreshEnabled && !allowed;
    if (!visible || !state.autoRefreshEnabled || (!allowed && !openingOnly)) stopTimer();
    else if (interval !== state.refreshInterval) {
      stopTimer();
      interval = state.refreshInterval;
      timer = timers.setInterval(() => refresh({ forced:false, scheduled:true }), interval);
      if (wasPaused || immediate || openingOnly) refresh({ forced:true, scheduled:true });
    } else if(wasPaused && allowed) {
      // A temporary opening-observation timer already exists. Let the
      // original normal quote flow resume immediately at 09:30.
      refresh({forced:false,scheduled:true});
    }
    onStatus();
  }
  function stop() {
    lifecycle++;
    inFlight = false;
    stopTimer(); scope.cancel(); preloadScope.cancel(); getState().loading = false;
    if (preloadTimer !== null) timers.clearTimeout(preloadTimer);
    preloadTimer = null;
    if (checker !== null) timers.clearInterval(checker);
    checker = null;
  }
  function startChecker(warm, apply) {
    if (checker !== null) timers.clearInterval(checker);
    const owner = ++lifecycle;
    Promise.resolve().then(warm).catch(() => {}).finally(() => { if (owner === lifecycle) apply(); });
    checker = timers.setInterval(apply, 30000);
  }
  function preload(codes) {
    if (!fetchKline || !codes?.length) return;
    if (preloadTimer !== null) timers.clearTimeout(preloadTimer);
    const token = preloadScope.begin();
    let cursor = 0;
    const next = async () => {
      preloadTimer = null;
      if (!preloadScope.isCurrent(token)) return;
      const batch = codes.slice(cursor, cursor += 3);
      await Promise.allSettled(batch.map(code => fetchKline(code, { period: '1d', sharedCache: true, signal: token.signal })));
      if (preloadScope.isCurrent(token) && cursor < codes.length) preloadTimer = timers.setTimeout(next, 200);
    };
    preloadTimer = timers.setTimeout(next, 0);
  }
  function syncWatchList(state) {
    state.watchList = storage.get();
    // 另一个标签页可能删除了本页展开的标的。移除行前必须释放原图表和定时器。
    const wanted = new Set(state.watchList);
    for (const code of state.expandedCodes || []) if (!wanted.has(code)) onRemove(code);
    for (const code of state.selected || []) if (!wanted.has(code)) state.selected.delete(code);
  }
  function addCodes(codes) {
    const state = getState();
    const existing = new Set(state.watchList);
    const added = [...new Set(codes)].filter(code => !existing.has(code));
    if (added.length) storage.add(added.length === 1 ? added[0] : added);
    syncWatchList(state);
    return added;
  }
  function removeCodes(codes) {
    const state = getState();
    storage.remove(codes);
    for (const code of codes) {
      state.selected.delete(code);
      state.quotes.delete(code);
      state.subscribed.delete(code);
      delete state.alertStates[code];
      onRemove(code);
    }
    syncWatchList(state);
  }
  return { refresh, preload, getRefreshCodes, startChecker, stop, stopTimer, applySchedule, addCodes, removeCodes,
    inspect: () => ({
      inFlight: !!inFlight,
      pollTimerAlive: timer !== null,
      pollTimerId: timer,
      timerCount: Number(timer !== null) + Number(checker !== null) + Number(preloadTimer !== null)
    }) };
}
