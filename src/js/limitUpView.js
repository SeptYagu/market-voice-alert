import { el, icon, chartTrigger, checkTarget, rememberFocus } from './views/ui.js';
import { renderHeaderView } from './views/headerView.js';
import { getCurrentTheme } from './theme.js';
// 涨停看板视图。纯渲染：传入 root + state + callbacks，输出 DOM 树。
import {
  formatNumber,
  formatAmount,
  formatPercent,
  LIMIT_UP_REFRESH_OPTIONS,
  formatCacheAge,
  intradaySourceLabel
} from './format.js';
import { PERIODS, PERIOD_LABELS } from './kline.js';
import { formatLimitUpCounts, sortLimitUpGroupItems } from './limitUp.js';
import { getBeijingDate, shiftCalendarDate } from './time.js';
import { openingRatioDisplay } from './services/auctionRatio.js';

const SORT_LABELS = Object.freeze({
  count: '连板',
  price: '现价',
  pct: '涨幅',
  open: '开盘',
  auctionRatio: '竞价量比',
  amount: '成交额',
  time: '最终封板',
  break: '炸板'
});

function isAutoRefreshEnabled(state) {
  return state && state.autoRefreshEnabled !== undefined ? !!state.autoRefreshEnabled : !!(state && state.timer);
}

function autoRefreshButtonText(state) {
  if (!isAutoRefreshEnabled(state)) return '开始自动刷新';
  return state.autoRefreshPausedBySchedule ? '自动刷新已暂停' : '停止自动刷新';
}

function autoRefreshButtonTitle(state) {
  if (!isAutoRefreshEnabled(state)) return '开始自动刷新';
  return state.autoRefreshPausedBySchedule ? '非交易时段，自动刷新将在开盘后恢复' : '停止自动刷新';
}

function buildIntradayStatusParts(inst) {
  const parts = [];
  if (inst && inst.intradayLoading) parts.push('分时加载中...');
  if (inst && inst.intradayError) parts.push(`错误: ${inst.intradayError}`);
  if (
    inst &&
    inst.intradayData &&
    Array.isArray(inst.intradayData.items) &&
    inst.intradayData.items.length &&
    !inst.intradayLoading &&
    !inst.intradayError
  ) {
    const items = inst.intradayData.items;
    const last = items[items.length - 1] || {};
    const source = intradaySourceLabel(inst.intradayData.source);
    const summary = [`${inst.selectedTradeDate || ''} · ${items.length} 点`];
    if (Number.isFinite(Number(last.close))) summary.push(formatNumber(last.close));
    if (Number.isFinite(Number(last.percent))) summary.push(formatPercent(last.percent));
    if (source) summary.push(source);
    parts.push(summary.join(' · '));
  } else if (!inst || (!inst.intradayLoading && !inst.intradayError)) {
    parts.push(inst && inst.selectedTradeDate ? `${inst.selectedTradeDate} · 暂无分时` : '点击右侧日K查看分时');
  }
  return parts;
}


function buildRefreshSelect(onChange) {
  return el('select', { id: 'limit-up-refresh', 'aria-label': '看板刷新间隔', on: { change: e => onChange(Number(e.target.value)) } },
    ...LIMIT_UP_REFRESH_OPTIONS.map(opt => el('option', { value: opt.value }, opt.label)));
}

function buildSortHeader(label, sortKey, group, ctx, cls = '') {
  const sort = (ctx.groupSort && ctx.groupSort[group.key]) || { key: ctx.sortKey || 'amount', direction: 'desc' };
  const active = sort && sort.key === sortKey;
  const dir = active ? sort.direction : '';
  const suffix = active ? (dir === 'asc' ? ' ↑' : ' ↓') : '';
  const ariaSort = active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
  return el(
    'th',
    {
      class: `${cls} lu-sortable${active ? ' active' : ''}`.trim(),
      title: `按${label}排序`,
      'aria-sort': ariaSort,
      on: {
        click: () => {
          if (typeof ctx.cb.sortGroup === 'function') ctx.cb.sortGroup(group.key, sortKey);
        }
      }
    },
    el('button', { type: 'button', 'data-focus-key': 'sort-' + group.key + '-' + sortKey }, label + suffix)
  );
}

function buildRow(item, ctx) {
  const direction = Number(item.changePercent) > 0 ? 'up' : (Number(item.changePercent) < 0 ? 'down' : 'flat');
  const isChecked = ctx.selectedCodes && ctx.selectedCodes.has(item.code);
  const isActive = ctx.expandedCodes && ctx.expandedCodes.has(item.code);
  const isPinned = ctx.pinnedCodes && ctx.pinnedCodes.has(item.code);
  const rowClasses = ['lu-row'];
  if (isActive) rowClasses.push('lu-active');
  if (isPinned) rowClasses.push('lu-pinned-row');

  const cb = el('input', {
    type: 'checkbox',
    'data-row-code': item.code, 'data-focus-key': 'check-' + item.code,
    checked: !!isChecked,
    on: {
      click: (e) => { e.stopPropagation(); },
      change: (e) => {
        if (typeof ctx.cb.toggleSelect === 'function') {
          ctx.cb.toggleSelect(item.code, !!e.target.checked);
        }
      }
    }
  });
  const pinBtn = el(
    'button',
    {
      'data-focus-key': 'pin-' + item.code,
      class: 'pin-btn' + (isPinned ? ' active' : ''),
      title: isPinned ? '取消固定' : '固定',
      'aria-label': isPinned ? `取消固定 ${item.name || item.code}` : `固定 ${item.name || item.code}`,
      on: {
        click: (e) => {
          e.stopPropagation();
          if (typeof ctx.cb.togglePin === 'function') ctx.cb.togglePin(item.code);
        }
      }
    },
    isPinned ? '取消固定' : '固定'
  );

  return el(
    'tr',
    {
      class: rowClasses.join(' '),
      'data-code': item.code,
      on: {
        click: (e) => {
          const target = e && e.target;
          if (target && target.tagName === 'INPUT') return;
          if (target && target.tagName === 'BUTTON') return;
          if (target && target.closest && (target.closest('.lu-check') || target.closest('.lu-pin'))) return;
          if (typeof ctx.cb.openKline === 'function') ctx.cb.openKline(item.code);
        }
      }
    },
    el('td', { class: 'lu-check', 'data-field': 'check' }, checkTarget(cb, '选择 ' + item.code)),
    el(
      'td',
      { class: 'lu-name', 'data-field': 'name' },
      item.name || '-',
      item.isST ? el('span', { class: 'lu-st-badge', title: 'ST / *ST 股票' }, 'ST') : null
    ),
    el('td', { class: 'lu-count num', 'data-field': 'count' }, `${item.limitUpCount || 0} 板`),
    el('td', { class: 'lu-price num', 'data-field': 'price' }, formatNumber(item.price)),
    el('td', { class: `lu-pct num ${direction}`, 'data-field': 'percent' }, formatPercent(item.changePercent)),
    el('td', { class: 'lu-code', 'data-field': 'code' },
      chartTrigger(item.code, item.code, isActive, code => ctx.cb.openKline?.(code))),
    el('td', { class: 'lu-pin', 'data-field': 'pin' }, pinBtn),
    el('td', { class: 'lu-open num', 'data-field': 'open' }, formatOpenPrice(item.open)),
    el('td', { class: 'lu-ratio num', 'data-field': 'ratio', title:openingRatioDisplay(ctx.auctionLookup?.(item.code)).title }, openingRatioDisplay(ctx.auctionLookup?.(item.code)).text),
    el('td', { class: 'lu-amount num', 'data-field': 'amount' }, formatAmount(item.amount)),
    el('td', { class: 'lu-final num', 'data-field': 'final' }, item.lastLimitTime || '-'),
    el('td', { class: 'lu-break num', 'data-field': 'break' }, String(item.breakCount || 0)),
    el('td', { class: 'lu-reason', 'data-field': 'reason', title: item.interpretation || '无龙虎榜信息' }, item.reason || '—')
  );
}

function buildInlineChartRow(item, ctx) {
  const inst = ctx.chartInstances && ctx.chartInstances.get(item.code);
  const period = (inst && inst.period) || '1d';
  const tabs = el('div', { class: 'period-tabs' });
  for (const p of Object.keys(PERIODS)) {
    tabs.appendChild(el(
      'button',
      {
        class: 'lu-period-tab' + (p === period ? ' active' : ''),
        'data-period': p, 'aria-pressed': String(p === period),
        on: { click: () => { if (typeof ctx.cb.changeKlinePeriod === 'function') ctx.cb.changeKlinePeriod(p, item.code); } }
      },
      PERIOD_LABELS[p]
    ));
  }
  const closeBtn = el(
    'button',
    {
      class: 'lu-chart-close', 'data-focus-key': 'chart-' + item.code,
      title: '关闭',
      on: { click: () => { if (typeof ctx.cb.closeKline === 'function') ctx.cb.closeKline(item.code); } }
    },
    icon('close'), '关闭'
  );
  // Phase 8: 重新加载数据按钮 (跳过 localStorage/in-memory 缓存, 强制从网络拉)
  const reloadBtn = el(
    'button',
    {
      class: 'lu-chart-reload',
      id: `lu-chart-reload-${item.code}`,
      title: '跳过缓存，从网络强制重新拉取',
      on: { click: () => { if (typeof ctx.cb.reloadKline === 'function') ctx.cb.reloadKline(item.code); } }
    },
    icon('refresh'), '重新加载'
  );
  const title = el(
    'div',
    { class: 'lu-chart-inline-title' },
    el('strong', {}, item.name || item.code),
    el('span', { class: 'lu-chart-inline-code' }, item.code)
  );
  const header = el(
    'div',
    { class: 'lu-chart-inline-header' },
    title,
    tabs,
    reloadBtn,
    closeBtn
  );
  const status = el('div', { class: 'chart-status', id: `lu-chart-status-${item.code}` });
  const intradayStatus = el('div', { class: 'chart-status', id: `lu-intraday-status-${item.code}` });
  const statusParts = [];
  if (inst && inst.loading) statusParts.push('图表加载中...');
  if (inst && inst.error) statusParts.push(`错误: ${inst.error}`);
  if (inst && inst.klineData && !inst.loading && !inst.error) {
    statusParts.push(`${PERIOD_LABELS[period] || period} · ${inst.klineData.items.length} 根`);
  }
  status.textContent = statusParts.join(' · ');
  if (inst && inst.error) status.className = 'chart-status has-error';
  const intradayParts = buildIntradayStatusParts(inst);
  intradayStatus.textContent = intradayParts.join(' · ');
  if (inst && inst.intradayError) intradayStatus.className = 'chart-status has-error';
  const intradayHost = el('div', { class: 'lu-intraday-chart-host', id: `lu-intraday-chart-host-${item.code}` });
  const host = el('div', { class: 'lu-chart-host', id: `lu-chart-host-${item.code}` });
  const split = el(
    'div',
    { class: 'chart-split lu-chart-split' },
    el('section', { class: 'chart-pane chart-pane-intraday', 'aria-label': (item.name || item.code) + ' 分时图' },
      el(
        'div',
        { class: 'chart-pane-title' },
        el('span', {}, '分时图'),
        el('span', { class: 'intraday-legend intraday-legend-price' }, '价格'),
        el('span', { class: 'intraday-legend intraday-legend-average' }, '均价')
      ),
      intradayStatus,
      intradayHost
    ),
    el('section', { class: 'chart-pane chart-pane-kline', 'aria-label': (item.name || item.code) + ' K线图' },
      el('div', { class: 'chart-pane-title' }, 'K线图'),
      status,
      host
    )
  );
  const td = el('td', { colspan: String(LU_TABLE_COLSPAN), class: 'lu-chart-td' },
    el('div', { class: 'lu-chart-content' }, header, split));
  return el('tr', { class: 'lu-chart-row', 'data-chart-for': item.code }, td);
}

function buildGroup(g, ctx, emptyRows = false) {
  const section = el('section', { class: 'lu-group panel', 'data-group': g.key });
  const head = el(
    'header',
    { class: 'lu-group-header' },
    el('h3', { class: 'lu-group-title' }, g.label),
    el('span', { class: 'lu-group-count' }, `${g.items.length} 只`)
  );
  section.appendChild(head);
  if (g.items.length) {
    const table = el('table', { class: 'lu-table', 'aria-label': g.label });
    const thead = el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { class: 'lu-check' }, '选'),
        el('th', { class: 'lu-name' }, '名称'),
        buildSortHeader(SORT_LABELS.count, 'count', g, ctx, 'lu-count num'),
        buildSortHeader(SORT_LABELS.price, 'price', g, ctx, 'lu-price num'),
        buildSortHeader(SORT_LABELS.pct, 'pct', g, ctx, 'lu-pct num'),
        el('th', { class: 'lu-code' }, '代码'),
        el('th', { class: 'lu-pin' }, '固定'),
        buildSortHeader(SORT_LABELS.open, 'open', g, ctx, 'lu-open num'),
        buildSortHeader(SORT_LABELS.auctionRatio, 'auctionRatio', g, ctx, 'lu-ratio num'),
        buildSortHeader(SORT_LABELS.amount, 'amount', g, ctx, 'lu-amount num'),
        buildSortHeader(SORT_LABELS.time, 'time', g, ctx, 'lu-final num'),
        buildSortHeader(SORT_LABELS.break, 'break', g, ctx, 'lu-break num'),
        el('th', { class: 'lu-reason', title: '来源: AKTools stock_lhb_detail_em，龙虎榜上榜原因，不是涨停原因' }, '龙虎榜')
      )
    );
    table.appendChild(thead);
    const tbody = el('tbody', {});
    for (const it of emptyRows ? [] : g.items) {
      tbody.appendChild(buildRow(it, ctx));
      if (ctx.expandedCodes && ctx.expandedCodes.has(it.code)) {
        tbody.appendChild(buildInlineChartRow(it, ctx));
      }
    }
    table.appendChild(tbody);
    section.appendChild(el('div', { class: 'lu-group-body', role: 'region', 'aria-label': g.label + '，可横向滚动', tabindex: '0' }, table));
  }
  return section;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function patchLimitUpStatus(status, state) {
  if (!status) return;
  const parts = [formatLimitUpCounts(state.groups)];
  if (state.selectedDate) parts.push(state.selectedDate);
  if (state.loading) parts.push('加载中...');
  if (state.error) parts.push(`错误: ${state.error}`);
  const cacheAge = formatCacheAge(state.generatedAt, state.stale);
  if (cacheAge) parts.push(cacheAge);
  if (state.consecutiveEmptyFetches > 0 && state.lastNonEmptyAt) {
    const ts = state.lastNonEmptyAt.toLocaleTimeString();
    parts.push(`缓存自 ${ts} · 已空 ${state.consecutiveEmptyFetches} 次`);
  } else if (state.lastUpdate) {
    parts.push(`更新于 ${state.lastUpdate.toLocaleTimeString()}`);
  }
  status.classList.toggle('has-warning', !!(state.error || state.stale || state.consecutiveEmptyFetches));
  setText(status, parts.join(' · '));
}

function formatOpenPrice(value) {
  return Number(value) > 0 ? formatNumber(value) : '-';
}

function buildToolbar(ctx) {
  const call = (key, ...args) => {
    if (typeof ctx.cb[key] === 'function') ctx.cb[key](...args);
  };
  let renderedDate, latestDate, previousDate, nextDate, autoEnabled;
  const changeDate = value => {
    if (typeof ctx.cb.onDateChange !== 'function') return;
    renderedDate = undefined; // The controller can resolve an explicit edit to the same trading day.
    call('onDateChange', value);
  };
  const date = el('input', {
    type: 'date', id: 'lu-date', class: 'lu-date-input', title: '非交易日会自动跳到最近一个交易日',
    on: { change: e => changeDate(e.target.value || null) }
  });
  const prev = el('button', {
    class: 'lu-date-shift', id: 'lu-date-prev', title: '前一个交易日',
    on: { click: () => { if (previousDate) changeDate(previousDate); } }
  }, '前一天');
  const next = el('button', {
    class: 'lu-date-shift', id: 'lu-date-next', title: '后一个交易日',
    on: { click: () => { if (!next.disabled) changeDate(nextDate); } }
  }, '后一天');
  const today = el('button', {
    class: 'lu-date-today', id: 'lu-date-today', title: '回到今天',
    on: { click: () => changeDate(latestDate) }
  }, '今天');
  const refresh = buildRefreshSelect(ms => call('onRefreshChange', ms));
  const counter = el('span', { class: 'lu-selected-count', id: 'lu-selected-count' });
  const add = el('button', {
    id: 'lu-add-selected', class: 'btn-primary', on: { click: () => call('addSelectedAndNavigate', [...ctx.selectedCodes]) }
  }, icon('plus'), '添加选中');
  const selectLink = (id, label, handler) => el('button', {
    class: 'lu-select-link btn-plain', id, on: { click: () => call(handler) }
  }, label);
  const toggle = el('button', {
    id: 'lu-auto-refresh-toggle', on: { click: () => call('toggleAutoRefresh', !autoEnabled) }
  });
  const hint = el('span', { class: 'lu-hint status-bar', id: 'lu-status' });
  const node = el('section', { class: 'panel toolbar lu-toolbar', 'aria-labelledby': 'lu-title' },
    el('div', { class: 'section-heading' },
      el('h2', { id: 'lu-title' }, icon('list'), '涨停看板'), hint
    ),
    el('div', { class: 'lu-toolbar-row' },
      el('div', { class: 'lu-inline' }, el('label', { class: 'lu-inline-label', for: 'lu-date' }, '日期'),
        el('div', { class: 'lu-date-wrap' }, prev, date, next, today)),
      el('div', { class: 'refresh-actions' },
        el('button', { on: { click: () => call('fetchList') } }, icon('refresh'), '立即刷新'), refresh, toggle),
      el('div', { class: 'lu-select-wrap' },
        selectLink('lu-select-all', '全选', 'selectAll'),
        selectLink('lu-select-none', '取消全选', 'selectNone'), counter, add)
    ),
    el('p', { class: 'scroll-hint' }, '左右滑动查看更多行情，点击列名排序。')
  );

  function update(state) {
    latestDate = state.latestTradingDate || getBeijingDate();
    previousDate = state.previousTradingDate || null;
    nextDate = state.nextTradingDate || null;
    const selected = state.selectedDate || latestDate;
    if (date.max !== latestDate) date.max = latestDate;
    // Unrelated quote/group refreshes must not overwrite a native date edit.
    if (selected !== renderedDate) {
      date.value = selected;
      renderedDate = selected;
    }
    prev.disabled = !previousDate;
    next.disabled = !nextDate || selected >= latestDate;
    const option = LIMIT_UP_REFRESH_OPTIONS.find(opt => opt.value === state.refreshInterval) || LIMIT_UP_REFRESH_OPTIONS[0];
    if (refresh.value !== String(option.value)) refresh.value = String(option.value);
    const count = ctx.selectedCodes.size;
    add.disabled = !count;
    setText(counter, `${count} 已选`);
    autoEnabled = isAutoRefreshEnabled(state);
    toggle.classList.toggle('btn-ctl-active', autoEnabled);
    toggle.setAttribute('aria-pressed', String(autoEnabled));
    toggle.title = autoRefreshButtonTitle(state);
    setText(toggle, autoRefreshButtonText(state));
    patchLimitUpStatus(hint, state);
  }
  return { node, update };
}

// 表头 + 图表行 colspan 必须同步
const LU_TABLE_COLSPAN = 13;

export function shiftDateString(yyyymmdd, deltaDays) {
  const base = yyyymmdd || getBeijingDate();
  return shiftCalendarDate(base, deltaDays);
}

function sortAuction(items, sort, lookup) {
  if (sort.key !== 'auctionRatio') return items;
  return items.map(item => ({item, value:lookup?.(item.code)?.value})).sort((a,b) => {
    const av=Number.isFinite(a.value), bv=Number.isFinite(b.value);
    if(av!==bv) return av?-1:1;
    if(!av) return a.item.code.localeCompare(b.item.code);
    return (sort.direction==='asc'? a.value-b.value : b.value-a.value) || a.item.code.localeCompare(b.item.code);
  }).map(row=>row.item);
}

export function getLimitUpViewGroups(state) {
  const pins = state.pinnedCodes || new Set();
  const itemByCode = new Map();
  for (const item of [...(state.items || []), ...(state.groups || []).flatMap(g => g.items || [])]) {
    if (item?.code && !itemByCode.has(item.code)) itemByCode.set(item.code, item);
  }
  const groupSort = key => state.groupSort?.[key] || {key:state.sortKey || 'amount', direction:'desc'};
  const sort = groupSort('pinned');
  const pinned = [...pins].map(code=>itemByCode.get(code)).filter(Boolean);
  return [{key:'pinned', label:'置顶股票', items:sort.key==='auctionRatio'
    ? sortAuction(pinned,sort,state.auctionLookup) : sortLimitUpGroupItems(pinned,sort.key,sort.direction)
  }, ...(state.groups || []).map(g => ({...g, items:sortAuction((g.items || []).filter(item=>!pins.has(item.code)),groupSort(g.key),state.auctionLookup)}))];
}

function viewContext(state, cb) {
  return { selectedCodes: state.selectedCodes || new Set(), expandedCodes: state.expandedCodes || new Set(),
    chartInstances: state.chartInstances || new Map(), groupSort: state.groupSort || {},
    sortKey: state.sortKey || 'amount', pinnedCodes: state.pinnedCodes || new Set(), auctionLookup:state.auctionLookup, cb };
}

const pageIndexes = new WeakMap();

export function limitUpRowsMatchDom(groupsSection, expectedGroups, items, pinnedCodes, pinnedSort = { key: 'amount', direction: 'desc' }) {
  if (!groupsSection) return false;
  const domGroups = Array.from(groupsSection.querySelectorAll('section.lu-group[data-group]'));
  const groups = expectedGroups || [];
  const pins = pinnedCodes instanceof Set ? pinnedCodes : new Set(pinnedCodes || []);

  // 渲染器始终在最前渲染置顶分组；有置顶时普通组已剔除置顶股
  const hasPinnedSection = domGroups.length > 0 && domGroups[0].getAttribute('data-group') === 'pinned';
  const itemByCode = new Map((items || []).map(item => [item.code, item]));
  const pinnedItems = sortLimitUpGroupItems(
    [...pins].map(code => itemByCode.get(code)).filter(Boolean), pinnedSort.key, pinnedSort.direction
  );
  const pinnedRows = hasPinnedSection ? [...domGroups[0].querySelectorAll('tr[data-code]')] : [];
  if (pinnedRows.length !== pinnedItems.length ||
      pinnedRows.some((row, index) => row.getAttribute('data-code') !== pinnedItems[index].code)) return false;
  const dataGroups = hasPinnedSection ? domGroups.slice(1) : domGroups;
  if (dataGroups.length !== groups.length) return false;

  let totalRows = hasPinnedSection ? domGroups[0].querySelectorAll('tr[data-code]').length : 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const sec = dataGroups[i];
    if (sec.getAttribute('data-group') !== g.key) return false;
    const domRows = sec.querySelectorAll('tr[data-code]');
    const gItems = (g.items || []).filter((it) => !pins.has(it.code));
    totalRows += gItems.length;
    if (domRows.length !== gItems.length) return false;
    for (let j = 0; j < gItems.length; j++) {
      if (domRows[j].getAttribute('data-code') !== gItems[j].code) return false;
    }
  }
  return totalRows === (items || []).length;
}

export function patchRow(row, item, ctx) {
  const active = ctx.expandedCodes && ctx.expandedCodes.has(item.code);
  const pinned = ctx.pinnedCodes && ctx.pinnedCodes.has(item.code);
  row.classList.toggle('lu-active', active);
  row.classList.toggle('lu-pinned-row', pinned);
  row.querySelector('.chart-trigger')?.setAttribute('aria-expanded', String(!!active));
  const checkInput = row.querySelector('input[data-row-code]');
  if (checkInput) checkInput.checked = !!(ctx.selectedCodes && ctx.selectedCodes.has(item.code));
  const pin = row.querySelector('.pin-btn');
  if (pin) {
    pin.classList.toggle('active', pinned);
    pin.textContent = pinned ? '取消固定' : '固定';
    pin.title = pin.textContent;
    pin.setAttribute('aria-label', `${pin.textContent} ${item.name || item.code}`);
  }
  const ratio=openingRatioDisplay(ctx.auctionLookup?.(item.code));
  const values = { count: `${item.limitUpCount || 0} 板`, price: formatNumber(item.price),
    percent: formatPercent(item.changePercent), open: formatOpenPrice(item.open), ratio: ratio.text,
    amount: formatAmount(item.amount), final: item.lastLimitTime || '-', break: String(item.breakCount || 0), reason: item.reason || '—' };
  for (const [field, value] of Object.entries(values)) {
    const cell = row.querySelector(`[data-field="${field}"]`);
    if (cell) cell.textContent = value;
  }
  const ratioEl=row.querySelector('[data-field="ratio"]');
  if(ratioEl) ratioEl.title=ratio.title;
  const pctEl = row.querySelector('[data-field="percent"]');
  if (pctEl) {
    pctEl.className = `lu-pct num ${Number(item.changePercent) > 0 ? 'up' : Number(item.changePercent) < 0 ? 'down' : 'flat'}`;
  }
  const reasonEl = row.querySelector('[data-field="reason"]');
  if (reasonEl) {
    reasonEl.title = item.interpretation || '无龙虎榜信息';
  }
  const name = row.querySelector('[data-field="name"]');
  if (name) {
    name.textContent = item.name || '-';
    if (item.isST) name.appendChild(el('span', { class: 'lu-st-badge', title: 'ST / *ST 股票' }, 'ST'));
  }
}

export function patchLimitUpRows(root, state) {
  if (!root) return false;
  const groupsSection = root.querySelector('#lu-groups');
  if (!groupsSection) return false;

  const lu = state || {};
  const pinnedSort = (lu.groupSort && lu.groupSort.pinned) || lu.pinnedSort || { key: lu.sortKey || 'amount', direction: 'desc' };
  const auctionSorted = lu.sortKey==='auctionRatio' || Object.values(lu.groupSort || {}).some(sort=>sort.key==='auctionRatio');
  if (auctionSorted) {
    const expected=getLimitUpViewGroups(lu);
    const sections=[...groupsSection.querySelectorAll('section.lu-group[data-group]')];
    if(sections.length!==expected.length || expected.some((g,i)=>{
      const rows=[...sections[i].querySelectorAll('tr[data-code]')];
      return sections[i].dataset.group!==g.key || rows.length!==g.items.length || rows.some((row,j)=>row.dataset.code!==g.items[j].code);
    })) return false;
  } else if (!limitUpRowsMatchDom(groupsSection, lu.groups, lu.items, lu.pinnedCodes, pinnedSort)) return false;

  const index = pageIndexes.get(root);
  const ctx = index ? index.ctx : viewContext(lu, {});
  ctx.selectedCodes = lu.selectedCodes || ctx.selectedCodes || new Set();
  ctx.expandedCodes = lu.expandedCodes || ctx.expandedCodes || new Set();
  ctx.pinnedCodes = lu.pinnedCodes || ctx.pinnedCodes || new Set();
  ctx.auctionLookup = lu.auctionLookup;
  index?.toolbar.update(lu);

  const itemMap = new Map((lu.items || []).map((it) => [it.code, it]));
  const rows = groupsSection.querySelectorAll('tr[data-code]');
  for (const row of rows) {
    const code = row.getAttribute('data-code');
    const item = itemMap.get(code);
    if (!item) continue;
    patchRow(row, item, ctx);
  }
  return true;
}

function reconcileGroups(index, state) {
  const ctx = index.ctx;
  const groups = getLimitUpViewGroups(state);
  const wanted = new Set(groups.flatMap(g => g.items.map(item => item.code)));
  for (const [code, row] of index.rows) {
    if (!wanted.has(code)) { row.remove(); index.rows.delete(code); }
  }
  for (const [code, row] of index.charts) {
    if (!wanted.has(code) || !ctx.expandedCodes.has(code)) { row.remove(); index.charts.delete(code); }
  }
  for (const [key, group] of index.groups) {
    if (!groups.some(g => g.key === key)) { group.remove(); index.groups.delete(key); }
  }
  let groupCursor = index.wrap.firstElementChild;
  for (const g of groups) {
    let section = index.groups.get(g.key);
    const sort = ctx.groupSort[g.key] || { key: ctx.sortKey, direction: 'desc' };
    const sortKey = JSON.stringify(sort);
    if (!section) {
      section = buildGroup(g, ctx, true);
      index.groups.set(g.key, section);
    } else if (g.items.length && !section.querySelector('tbody')) {
      section.appendChild(buildGroup(g, ctx, true).querySelector('.lu-group-body'));
    } else if (g.items.length && section.dataset.sort !== sortKey) {
      const header = buildGroup(g, ctx, true).querySelector('thead');
      section.querySelector('thead').replaceWith(header);
    }
    section.dataset.sort = sortKey;
    section.classList.toggle('lu-empty', !g.items.length);
    section.querySelector('.lu-group-title').textContent = g.label;
    section.querySelector('.lu-group-count').textContent = `${g.items.length} 只`;
    if (section === groupCursor) groupCursor = groupCursor.nextElementSibling;
    else index.wrap.insertBefore(section, groupCursor);
    const body = section.querySelector('tbody');
    if (!g.items.length) continue;
    let cursor = body.firstElementChild;
    const place = node => {
      if (node === cursor) cursor = cursor.nextElementSibling;
      else body.insertBefore(node, cursor);
    };
    for (const item of g.items) {
      let row = index.rows.get(item.code);
      if (!row) { row = buildRow(item, ctx); index.rows.set(item.code, row); }
      else patchRow(row, item, ctx);
      place(row);
      if (ctx.expandedCodes.has(item.code)) {
        let chart = index.charts.get(item.code);
        if (!chart) { chart = buildInlineChartRow(item, ctx); index.charts.set(item.code, chart); }
        for (const tab of chart.querySelectorAll('[data-period]')) {
          const active = tab.dataset.period === ctx.chartInstances.get(item.code)?.period;
          tab.classList.toggle('active', active);
          tab.setAttribute('aria-pressed', String(active));
        }
        place(chart);
      }
    }
  }
  for (const g of groups) if (!g.items.length) index.groups.get(g.key).querySelector('.lu-group-body')?.remove();
}

// Public API: renderLimitUpPage(root, state, callbacks)
//
// Each expanded quote owns one chart row spanning LU_TABLE_COLSPAN columns.
// The controller finds its two chart hosts using the quote code.
//
// callbacks: {
//   navigateTo(path)
//   addToWatchListAndNavigate(code)   — legacy / unused by row click now
//   onRefreshChange(ms)
//   fetchList()
//   onSortChange(key)
//   selectAll() / selectNone() / toggleSelect(code, checked)
//   addSelectedAndNavigate(codes)
//   openKline(code) / closeKline() / changeKlinePeriod(period)
//   onLiveTickUpdate()
// }
export function renderLimitUpPage(root, state, callbacks) {
  if (!root) return;
  const cb = callbacks || {};
  const s = state || { groups: [], refreshInterval: 30000, sortKey: 'amount', selectedCodes: new Set() };

  let index = pageIndexes.get(root);
  if (!index || !root.contains(index.wrap)) {
    const ctx = viewContext(s, cb);
    const toolbar = buildToolbar(ctx);
    const wrap = el('div', { class: 'lu-groups', id: 'lu-groups' });
    const header = renderHeaderView({ currentTheme: getCurrentTheme(), route: '#/limit-up', onToggleTheme: cb.onToggleTheme });
    root.replaceChildren(header, el('main', { class: 'board-content' }, toolbar.node, wrap));
    index = { wrap, toolbar, ctx, rows: new Map(), charts: new Map(), groups: new Map() };
    pageIndexes.set(root, index);
  } else {
    Object.assign(index.ctx, viewContext(s, cb));
  }
  index.toolbar.update(s);
  const restore = rememberFocus(index.wrap);
  reconcileGroups(index, s);
  restore();
}
