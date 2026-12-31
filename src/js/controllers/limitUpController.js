import { createRequestScope } from '../services/requestScope.js';
// 涨停看板控制器（状态、数据抓取、筛选排序与图表交互）
import {
  fetchLimitUpList,
  fetchLimitUpReasons,
  fetchLimitUpMetadataBatch,
  clearLimitUpMetadataCache
} from '../limitUpApi.js';
import { buildLimitUpGroups, mergeLiveTicks, pickLimitUpQuote, sortLimitUpGroupItems } from '../limitUp.js';
import { renderLimitUpPage, getLimitUpViewGroups, patchLimitUpRows, patchLimitUpStatus } from '../limitUpView.js';
export { limitUpRowsMatchDom } from '../limitUpView.js';
import {
  fetchTradeCalendar,
  getAdjacentTradingDates,
  resolveLatestTradingDate
} from '../tradeCalendar.js';
import { getBeijingDate } from '../time.js';
import { fetchQuotes } from '../api.js';
import {
  createChartState
} from './chartRowController.js';
import {
  setLimitUpPinnedCodes,
  patchLimitUpSettings
} from '../storage.js';

import { DEFAULT_PERIOD } from '../kline.js';

function withBoardQuote(item, quote) {
  return {
    ...item,
    liveQuote: quote.quoteDate ? quote : undefined,
    price: quote.price,
    change: Number.isFinite(quote.change) ? quote.change : item.change,
    changePercent: Number.isFinite(quote.changePercent) ? quote.changePercent : item.changePercent,
    amount: quote.amount > 0 ? quote.amount : item.amount,
    open: quote.open > 0 ? quote.open : item.open,
    openChangePercent: Number.isFinite(quote.openChangePercent) ? quote.openChangePercent : item.openChangePercent,
    volumeRatio: quote.volumeRatio ?? item.volumeRatio
  };
}

export function applyLimitUpFetchResult(luState, items) {
  const prev = luState || {};
  const now = new Date();
  const sortKey = prev.sortKey || 'amount';
  // 列表刷新和行情补取不是同时返回的。按标的保留本交易日最后一笔有效报价。
  const day = prev.selectedDate?.replaceAll('-', '');
  // 个别标的可能暂时缺席某轮列表。只在相同交易日保留缺席标的的报价。
  const saved = new Map(day && prev.retainedDay === day ? prev.absentQuotes : []);
  if (day) {
    for (const item of prev.items || []) {
      if (item.liveQuote?.quoteDate === day && !item.liveQuote.stale) saved.set(item.code, item.liveQuote);
    }
  }
  const retainQuotes = list => saved.size ? list.map(it => {
    const quote = saved.get(it.code);
    saved.delete(it.code);
    if (!quote) return it;
    return withBoardQuote(it, quote);
  }) : list;
  if (Array.isArray(items) && items.length > 0) {
    const next = {
      ...prev,
      sortKey,
      items: retainQuotes(items),
      retainedDay: day,
      absentQuotes: saved,
      lastNonEmptyItems: items,
      lastNonEmptyAt: now,
      consecutiveEmptyFetches: 0
    };
    return { ...next, groups: buildLimitUpGroupsForState(next) };
  }
  const cached = Array.isArray(prev.lastNonEmptyItems) ? prev.lastNonEmptyItems : [];
  const displayItems = cached.length ? retainQuotes(cached) : [];
  const next = {
    ...prev,
    sortKey,
    items: displayItems,
    retainedDay: day,
    absentQuotes: saved,
    consecutiveEmptyFetches: (Number(prev.consecutiveEmptyFetches) || 0) + 1
  };
  return { ...next, groups: buildLimitUpGroupsForState(next) };
}

export function buildLimitUpGroupsForState(luState) {
  const s = luState || {};
  const baseSort = s.sortKey || 'amount';
  const groups = buildLimitUpGroups(s.items || [], baseSort);
  const groupSort = s.groupSort || {};
  return groups.map((g) => {
    const sort = groupSort[g.key] || { key: baseSort, direction: 'desc' };
    return {
      ...g,
      items: sortLimitUpGroupItems(g.items, sort.key || baseSort, sort.direction || 'desc')
    };
  });
}

export function hasLimitUpMetadata(item) {
  if (!item) return false;
  return (
    item.limitUpCount !== undefined &&
    item.firstLimitTime !== undefined &&
    item.lastLimitTime !== undefined &&
    item.breakCount !== undefined
  );
}

export function createLimitUpController(appContext) {
  const {
    getState,
    getAuctionLookup = () => () => null,
    limitUpChartMgr,
    onToggleTheme,
    onNavigate,
    onAddToWatchList,
    flashInfo,
    refreshNow,
    renderData,
    isDataAutoRefreshAllowedNow,
    preloadKlineForCodes
  } = appContext;

  let limitUpRootEl = null;
  const listScope = createRequestScope();

  function getLimitUpState() {
    return getState().limitUp;
  }

  function isLimitUpDateToday(date = getLimitUpState().selectedDate) {
    return date === getBeijingDate();
  }

  function getChartQuote(code) {
    const shared = getState().quotes.get(code);
    const item = getLimitUpState().items.find(row => row.code === code);
    return pickLimitUpQuote(item?.liveQuote, shared);
  }

  function updateLimitUpStatusBar() {
    if (limitUpRootEl) patchLimitUpStatus(limitUpRootEl.querySelector('#lu-status'), getLimitUpState());
  }

  function patchLimitUpQuoteCells() {
    if (!limitUpRootEl) return false;
    const lu = getLimitUpState();
    lu.auctionLookup = getAuctionLookup(lu.selectedDate);
    if (!patchLimitUpRows(limitUpRootEl, lu)) {
      return false;
    }
    updateLimitUpStatusBar();
    return true;
  }

  function rerenderLimitUpPage() {
    if (!limitUpRootEl) return;
    const lu = getLimitUpState();
    lu.auctionLookup = getAuctionLookup(lu.selectedDate);
    const visible = new Set(getLimitUpViewGroups(lu).flatMap(g => g.items.map(item => item.code)));
    for (const code of [...lu.selectedCodes]) if (!visible.has(code)) lu.selectedCodes.delete(code);
    for (const code of [...lu.expandedCodes]) if (!visible.has(code)) closeLimitUpChart(code, { render: false });
    renderLimitUpPage(limitUpRootEl, lu, {
      onToggleTheme,
      navigateTo: (path) => onNavigate(path),
      addToWatchListAndNavigate: handleLimitUpAddAndNavigate,
      onRefreshChange: handleLimitUpRefreshChange,
      fetchList: fetchLimitUpListNow,
      onLiveTickUpdate: applyLiveTicksToLimitUp,
      onSortChange: handleLimitUpSortChange,
      sortGroup: handleLimitUpGroupSort,
      toggleAutoRefresh: handleLimitUpAutoRefreshToggle,
      togglePin: handleLimitUpPinToggle,
      toggleSelect: handleLimitUpToggleSelect,
      selectAll: handleLimitUpSelectAll,
      selectNone: handleLimitUpSelectNone,
      addSelectedAndNavigate: handleLimitUpAddSelectedAndNavigate,
      openKline: handleLimitUpOpenKline,
      closeKline: handleLimitUpCloseKline,
      changeKlinePeriod: handleLimitUpKlinePeriodChange,
      onDateChange: handleLimitUpDateChange,
      reloadKline: _handleLimitUpForceReloadChart
    });
    for (const code of lu.expandedCodes) {
      if (lu.expandedCodes.has(code)) {
        mountLimitUpChart(code);
      }
    }
  }

  async function ensureLimitUpTradingDate(
    rawDate = getLimitUpState().selectedDate || getBeijingDate(),
    requestSeq = null
  ) {
    const lu = getLimitUpState();
    lu.calendarLoading = true;
    try {
      const dates = await fetchTradeCalendar();
      const target = rawDate || getBeijingDate();
      const resolved = resolveLatestTradingDate(target, dates);
      const adj = getAdjacentTradingDates(resolved, dates);
      if (requestSeq !== null && requestSeq !== lu.requestSeq) {
        return resolved;
      }
      getState().tradingDates = dates;
      lu.tradingDates = dates;
      lu.selectedDate = resolved;
      lu.latestTradingDate = adj.latest;
      lu.previousTradingDate = adj.previous;
      lu.nextTradingDate = adj.next;
      return resolved;
    } finally {
      if (requestSeq === null || requestSeq === lu.requestSeq) {
        lu.calendarLoading = false;
      }
    }
  }

  function refreshLimitUpDateMeta() {
    const lu = getLimitUpState();
    const dates = lu.tradingDates;
    const adj = getAdjacentTradingDates(
      lu.selectedDate || getBeijingDate(),
      dates,
      getBeijingDate()
    );
    lu.selectedDate = adj.current;
    lu.latestTradingDate = adj.latest;
    lu.previousTradingDate = adj.previous;
    lu.nextTradingDate = adj.next;
  }

  function fetchLimitUpListNow() {
    clearLimitUpMetadataCache();
    const lu = getLimitUpState();
    lu.forceRefreshOnce = isLimitUpDateToday();
    return limitUpFetch();
  }

  async function limitUpFetch() {
    const lu = getLimitUpState();
    if (lu.loading) return;
    if (lu.abort) {
      try { lu.abort.abort(); } catch { /* ignore */ }
    }
    const requestSeq = lu.requestSeq + 1;
    lu.requestSeq = requestSeq;
    const token = listScope.begin();
    const controller = token.controller;
    lu.abort = controller;
    lu.loading = true;
    lu.error = null;
    if (!lu.items.length || !limitUpRootEl || !limitUpRootEl.firstElementChild) {
      rerenderLimitUpPage();
    } else {
      updateLimitUpStatusBar();
    }
    try {
      const date = await ensureLimitUpTradingDate(
        lu.selectedDate || getBeijingDate(),
        requestSeq
      );
      if (!listScope.isCurrent(token) || requestSeq !== lu.requestSeq || lu.selectedDate !== date) return;
      const forceRefresh = !!lu.forceRefreshOnce;
      lu.forceRefreshOnce = false;
      const rawItems = await fetchLimitUpList({
        signal: controller.signal,
        date,
        sharedCache: true,
        includeBroken: true,
        forceRefresh
      });
      if (!listScope.isCurrent(token) || requestSeq !== lu.requestSeq || lu.selectedDate !== date) return;
      lu.lastUpdate = new Date();
      lu.stale = !!rawItems.stale;
      lu.generatedAt = rawItems.generatedAt;
      const updated = applyLimitUpFetchResult(lu, rawItems);
      Object.assign(lu, updated);
      if (!patchLimitUpQuoteCells()) {
        rerenderLimitUpPage();
      }
      if (rawItems.length && isLimitUpDateToday(date)) {
        fetchQuotes(rawItems.map(item => item.code), { signal: controller.signal })
          .then(({ quotes }) => {
            const currentLu = getLimitUpState();
            if (!listScope.isCurrent(token) || requestSeq !== currentLu.requestSeq ||
                currentLu.selectedDate !== date || !isLimitUpDateToday(date)) return;
            const quoteMap = new Map(quotes.map(q => [q.code, q]));
            const shared = getState().quotes;
            const day = date.replaceAll('-', '');
            currentLu.items = currentLu.items.map((it) => {
              let q = pickLimitUpQuote(it.liveQuote, quoteMap.get(it.code));
              if (!q || q.stale || !(q.price > 0) || (q.quoteDate && q.quoteDate !== day)) return it;
              // 收盘后共享轮询已暂停。保留看板本次取得的带交易日期的完整报价，
              // 让先开图、后开图及 K 线后台重验都能使用同一份开高低收和量。
              if (q.quoteDate === day) {
                q = pickLimitUpQuote(q, shared.get(it.code));
                if (currentLu.expandedCodes.has(it.code)) limitUpChartMgr.applyLiveTick(it.code, q);
              }
              return withBoardQuote(it, q);
            });
            currentLu.groups = buildLimitUpGroupsForState(currentLu);
            if (!patchLimitUpQuoteCells()) {
              rerenderLimitUpPage();
            }
          })
          .catch(() => { /* best-effort live quote enrichment */ });
      }
      kickoffLimitUpMetadataFetch(rawItems, date, requestSeq, controller.signal);
      kickoffLimitUpReasonsFetch(date, forceRefresh, requestSeq, controller.signal);
      if (rawItems.length && typeof preloadKlineForCodes === 'function') {
        preloadKlineForCodes(rawItems.slice(0, 10).map((it) => it.code));
      }
    } catch (e) {
      if (listScope.isCurrent(token) && requestSeq === lu.requestSeq && e && e.name !== 'AbortError') {
        lu.error = e.message || String(e);
      }
    } finally {
      if (listScope.isCurrent(token) && requestSeq === lu.requestSeq) {
        if (lu.abort === controller) lu.abort = null;
        lu.loading = false;
        updateLimitUpStatusBar();
      }
    }
  }


  function kickoffLimitUpMetadataFetch(items, date, requestSeq = getLimitUpState().requestSeq, signal) {
    if (!Array.isArray(items) || !items.length) return;
    const codes = items.filter((it) => !hasLimitUpMetadata(it)).map((it) => it.code).filter(Boolean);
    if (!codes.length) return;
    fetchLimitUpMetadataBatch(codes, { date, signal })
      .then((metaMap) => {
        const lu = getLimitUpState();
        if (requestSeq !== lu.requestSeq || lu.selectedDate !== date) return;
        if (!metaMap || !metaMap.size) return;
        if (!lu.items.length) return;
        let changed = false;
        const merged = lu.items.map((it) => {
          const m = metaMap.get(it.code);
          if (!m) return it;
          changed = true;
          return { ...it, ...m };
        });
        if (!changed) return;
        lu.items = merged;
        lu.groups = buildLimitUpGroupsForState(lu);
        if (!patchLimitUpQuoteCells()) {
          rerenderLimitUpPage();
        }
      })
      .catch(() => { /* best-effort; ignore */ });
  }

  function kickoffLimitUpReasonsFetch(date, forceRefresh = false, requestSeq = getLimitUpState().requestSeq, signal) {
    fetchLimitUpReasons({ date, sharedCache: true, forceRefresh, signal })
      .then((reasonMap) => {
        const lu = getLimitUpState();
        if (requestSeq !== lu.requestSeq || lu.selectedDate !== date) return;
        if (!reasonMap) return;
        lu.reasonMap = reasonMap;
        if (!lu.items.length) return;
        let changed = false;
        const merged = lu.items.map((it) => {
          const r = reasonMap.get(it.code);
          if (!r) return it;
          if (it.reason === r.reason && it.interpretation === r.interpretation) return it;
          changed = true;
          return { ...it, reason: r.reason, interpretation: r.interpretation };
        });
        if (!changed) return;
        lu.items = merged;
        lu.groups = buildLimitUpGroupsForState(lu);
        if (!patchLimitUpQuoteCells()) {
          rerenderLimitUpPage();
        }
      })
      .catch(() => { /* best-effort; ignore */ });
  }

  function handleLimitUpDateChange(newDate) {
    closeAllLimitUpCharts();
    clearLimitUpMetadataCache();
    const lu = getLimitUpState();
    listScope.cancel();
    lu.requestSeq += 1;
    if (lu.abort) {
      try { lu.abort.abort(); } catch { /* ignore */ }
      lu.abort = null;
    }
    lu.selectedDate = newDate || getBeijingDate();
    lu.forceRefreshOnce = lu.selectedDate === getBeijingDate();
    lu.items = [];
    lu.absentQuotes = new Map();
    lu.groups = buildLimitUpGroupsForState(lu);
    lu.lastNonEmptyItems = [];
    lu.lastNonEmptyAt = null;
    lu.consecutiveEmptyFetches = 0;
    lu.reasonMap = new Map();
    lu.error = null;
    lu.loading = true;
    rerenderLimitUpPage();
    lu.loading = false;
    limitUpFetch();
  }

  function applyLiveTicksToLimitUp() {
    const lu = getLimitUpState();
    if (!lu.items.length) return;
    if (!isLimitUpDateToday()) return;
    const merged = mergeLiveTicks(lu.items, getState().quotes);
    if (merged === lu.items) return;
    lu.items = merged;
    lu.groups = buildLimitUpGroupsForState(lu);
    if (!patchLimitUpQuoteCells()) {
      rerenderLimitUpPage();
    }
  }

  function startLimitUpTimer({ immediate = true } = {}) {
    stopLimitUpTimer({ abort: false });
    const lu = getLimitUpState();
    if (!lu.autoRefreshEnabled) {
      lu.autoRefreshPausedBySchedule = false;
      rerenderLimitUpPage();
      return;
    }
    if (!isDataAutoRefreshAllowedNow()) {
      lu.autoRefreshPausedBySchedule = true;
      rerenderLimitUpPage();
      return;
    }
    const interval = lu.refreshInterval;
    if (!interval || interval < 1000) return;
    lu.autoRefreshPausedBySchedule = false;
    if (immediate) limitUpFetch();
    lu.timer = setInterval(() => {
      limitUpFetch();
    }, interval);
  }

  function stopLimitUpTimer({ abort = true } = {}) {
    const lu = getLimitUpState();
    if (lu.timer) {
      clearInterval(lu.timer);
      lu.timer = null;
    }
    if (abort) {
      listScope.cancel();
      lu.requestSeq += 1;
      lu.loading = false;
      lu.calendarLoading = false;
    }
    if (abort && lu.abort) {
      try { lu.abort.abort(); } catch { /* ignore */ }
      lu.abort = null;
    }
  }

  function handleLimitUpRefreshChange(newIntervalMs) {
    const lu = getLimitUpState();
    lu.refreshInterval = newIntervalMs;
    patchLimitUpSettings({ refreshInterval: newIntervalMs });
    if (lu.autoRefreshEnabled) startLimitUpTimer({ immediate: false });
  }

  function handleLimitUpAutoRefreshToggle(enabled) {
    const lu = getLimitUpState();
    lu.autoRefreshEnabled = !!enabled;
    if (enabled) startLimitUpTimer();
    else {
      stopLimitUpTimer();
      lu.autoRefreshPausedBySchedule = false;
    }
    rerenderLimitUpPage();
  }

  function handleLimitUpAddAndNavigate(code) {
    if (!code) return;
    onAddToWatchList(code);
  }

  function handleLimitUpSortChange(key) {
    const allowed = ['count', 'pct', 'time', 'amount', 'price', 'open', 'volumeRatio', 'auctionRatio', 'break'];
    if (!allowed.includes(key)) return;
    const lu = getLimitUpState();
    lu.sortKey = key;
    lu.groups = buildLimitUpGroupsForState(lu);
    rerenderLimitUpPage();
  }

  function handleLimitUpGroupSort(groupKey, key) {
    const allowed = ['count', 'pct', 'time', 'amount', 'price', 'open', 'volumeRatio', 'auctionRatio', 'break'];
    if (!groupKey || !allowed.includes(key)) return;
    const lu = getLimitUpState();
    const current = (lu.groupSort && lu.groupSort[groupKey]) || null;
    const direction = current && current.key === key && current.direction === 'desc' ? 'asc' : 'desc';
    lu.groupSort = {
      ...(lu.groupSort || {}),
      [groupKey]: { key, direction }
    };
    lu.groups = buildLimitUpGroupsForState(lu);
    rerenderLimitUpPage();
  }

  function handleLimitUpPinToggle(code) {
    if (!code) return;
    const lu = getLimitUpState();
    const pins = new Set(lu.pinnedCodes || []);
    if (pins.has(code)) pins.delete(code);
    else pins.add(code);
    lu.pinnedCodes = pins;
    setLimitUpPinnedCodes([...pins]);
    rerenderLimitUpPage();
  }

  function handleLimitUpToggleSelect(code, checked) {
    if (!code) return;
    const lu = getLimitUpState();
    if (checked) lu.selectedCodes.add(code);
    else lu.selectedCodes.delete(code);
    rerenderLimitUpPage();
  }

  function handleLimitUpSelectAll() {
    const lu = getLimitUpState();
    lu.selectedCodes = new Set(lu.items.map((it) => it.code));
    rerenderLimitUpPage();
  }

  function handleLimitUpSelectNone() {
    const lu = getLimitUpState();
    lu.selectedCodes = new Set();
    rerenderLimitUpPage();
  }

  function handleLimitUpAddSelectedAndNavigate() {
    const lu = getLimitUpState();
    const codes = lu.selectedCodes;
    if (!codes || !codes.size) return;
    let added = 0;
    const state = getState();
    for (const code of codes) {
      if (!state.watchList.includes(code)) {
        onAddToWatchList(code, { silent: true });
        added++;
      }
    }
    lu.selectedCodes = new Set();
    flashInfo(added > 0 ? `已加入监控 ${added} 只` : '已选标的已在监控列表');
    onNavigate('#/');
    refreshNow();
    renderData();
  }

  function handleLimitUpOpenKline(code) {
    if (!code) return;
    const lu = getLimitUpState();
    if (lu.expandedCodes.has(code)) {
      closeLimitUpChart(code);
      return;
    }
    lu.expandedCodes.add(code);
    lu.chartInstances.set(code, createChartState(DEFAULT_PERIOD));
    rerenderLimitUpPage();
    loadLimitUpKline(code);
  }

  function closeLimitUpChart(code, { render = true } = {}) {
    const lu = getLimitUpState();
    if (!code || !lu.expandedCodes.has(code)) return;
    lu.expandedCodes.delete(code);
    limitUpChartMgr.destroyCharts(code);
    lu.chartInstances.delete(code);
    if (render) rerenderLimitUpPage();
  }

  function closeAllLimitUpCharts() {
    const lu = getLimitUpState();
    for (const code of [...lu.expandedCodes]) closeLimitUpChart(code, { render: false });
    rerenderLimitUpPage();
  }

  function handleLimitUpCloseKline(code) {
    if (code) closeLimitUpChart(code);
    else closeAllLimitUpCharts();
  }

  function handleLimitUpKlinePeriodChange(p, code) {
    return limitUpChartMgr.handlePeriodChange(p, code);
  }

  function _handleLimitUpForceReloadChart(code) {
    if (!code) return;
    const lu = getLimitUpState();
    const inst = lu.chartInstances.get(code);
    if (!inst) return;
    inst.klineData = null;
    inst.loading = true;
    inst.error = null;
    inst._visibleRange = null;
    inst._intradayVisibleRange = null;
    if (inst.abort) try { inst.abort.abort(); } catch { /* ignore */ }
    rerenderLimitUpPage();
    // Force reload must bypass the kline cache, otherwise the "重新加载"
    // button can serve the stale cached data it was meant to replace.
    loadLimitUpKline(code, { force: true });
  }

  function _destroyLimitUpChart(code) {
    limitUpChartMgr.destroyCharts(code, { abort: false });
  }

  function mountLimitUpChart(code) {
    limitUpChartMgr.mountCharts(code);
  }

  function applyLimitUpLiveTickToChart(code, quoteOrPrice) {
    limitUpChartMgr.applyLiveTick(code, quoteOrPrice);
  }

  function loadLimitUpKline(code, options) {
    // Pass through options (e.g. { force: true }) so callers can bypass caches.
    limitUpChartMgr.loadKline(code, options);
  }

  return {
    setRootEl: (el) => { limitUpRootEl = el; },
    getChartQuote,
    getRootEl: () => limitUpRootEl,
    render: rerenderLimitUpPage,
    fetch: limitUpFetch,
    fetchListNow: fetchLimitUpListNow,
    applyLiveTicks: applyLiveTicksToLimitUp,
    startTimer: startLimitUpTimer,
    stopTimer: stopLimitUpTimer,
    closeChart: closeLimitUpChart,
    closeAllCharts: closeAllLimitUpCharts,
    mountChart: mountLimitUpChart,
    loadKline: loadLimitUpKline,
    applyLiveTickToChart: applyLimitUpLiveTickToChart,
    ensureTradingDate: ensureLimitUpTradingDate,
    refreshDateMeta: refreshLimitUpDateMeta,
    isDateToday: isLimitUpDateToday,
    handleRefreshChange: handleLimitUpRefreshChange,
    handleAutoRefreshToggle: handleLimitUpAutoRefreshToggle,
    handleDateChange: handleLimitUpDateChange,
    handleSortChange: handleLimitUpSortChange,
    handleGroupSort: handleLimitUpGroupSort,
    handlePinToggle: handleLimitUpPinToggle,
    handleToggleSelect: handleLimitUpToggleSelect,
    handleSelectAll: handleLimitUpSelectAll,
    handleSelectNone: handleLimitUpSelectNone,
    handleAddAndNavigate: handleLimitUpAddAndNavigate,
    handleAddSelectedAndNavigate: handleLimitUpAddSelectedAndNavigate,
    handleOpenKline: handleLimitUpOpenKline,
    handleCloseKline: handleLimitUpCloseKline,
    handleKlinePeriodChange: handleLimitUpKlinePeriodChange,
    handleForceReloadChart: _handleLimitUpForceReloadChart,
    destroyChart: _destroyLimitUpChart
  };
}
