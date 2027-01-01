import { el, icon, rememberFocus, chartTrigger, checkTarget, setInlineChart, setChartExpanded } from './ui.js';
// 监控列表表格视图组件与语义化单元格 Patch
import {
  formatNumber,
  formatPercent,
  formatAmount,
  formatPriceWithPercent,
  priceDirection
} from '../format.js';
import { PERIODS, PERIOD_LABELS } from '../kline.js';
import { isFutureCode } from '../futures/instrument.js';
import { isAuctionStock, openingRatioDisplay } from '../services/auctionRatio.js';

const STALE_QUOTE_TITLE = '该行情本轮未刷新成功，显示的是上一次有效报价';


export function buildWatchHeaderCheckbox(watchList = [], selectedSet = new Set(), onSelectAll, onSelectNone) {
  const total = (watchList || []).length;
  const checkedCount = watchList.filter(code => selectedSet.has(code)).length;
  const input = el('input', {
    type: 'checkbox',
    id: 'watch-select-all',
    title: '全选/取消全选',
    checked: total > 0 && checkedCount === total,
    on: {
      click: (e) => e.stopPropagation(),
      change: (e) => {
        if (e.target.checked) {
          if (onSelectAll) onSelectAll();
        } else {
          if (onSelectNone) onSelectNone();
        }
      }
    }
  });
  input.indeterminate = checkedCount > 0 && checkedCount < total;
  return input;
}

export function updateWatchHeaderCheckbox(watchList = [], selectedSet = new Set()) {
  const input = document.getElementById('watch-select-all');
  if (!input) return;
  const total = (watchList || []).length;
  const checkedCount = watchList.filter(code => selectedSet.has(code)).length;
  input.checked = total > 0 && checkedCount === total;
  input.indeterminate = checkedCount > 0 && checkedCount < total;
}

export function updateWatchSelection(watchList, selectedSet) {
  for (const input of document.querySelectorAll('#watch-tbody input[data-code]')) {
    input.checked = selectedSet.has(input.dataset.code);
  }
  updateWatchHeaderCheckbox(watchList, selectedSet);
}

export function renderRow(code, isActive, options = {}) {
  const {
    quotesMap,
    selectedSet = new Set(),
    subscribedSet = new Set(),
    useChartButton = false,
    auctionLookup,
    callbacks = {}
  } = options;

  const q = (quotesMap && typeof quotesMap.get === 'function' ? quotesMap.get(code) : null) || { code };
  const dir = priceDirection(Number(q.changePercent));
  const checkbox = el('input', {
    type: 'checkbox',
    'data-code': code,
    'data-focus-key': 'select-' + code,
    checked: selectedSet.has(code),
    on: {
      change: (e) => callbacks.onToggleSelect && callbacks.onToggleSelect(code, e.target.checked),
      click: (e) => e.stopPropagation()
    }
  });
  const subCheckbox = el('input', {
    type: 'checkbox',
    'data-code-sub': code,
    'data-focus-key': 'subscribe-' + code,
    title: '订阅播报/提醒',
    checked: subscribedSet.has(code),
    on: {
      change: (e) => callbacks.onToggleSubscribe && callbacks.onToggleSubscribe(code, e.target.checked),
      click: (e) => e.stopPropagation()
    }
  });
  const isFuture = q.type === 'future' || q.type === 'futures_global' || isFutureCode(code);
  const displayCode = isFuture ? code.toUpperCase() : code;
  const auction = !isFuture && typeof auctionLookup==='function' && isAuctionStock(code) ? openingRatioDisplay(auctionLookup(code)) : null;
  const priceDecimals = Number.isInteger(q.priceDecimals) && q.priceDecimals >= 0
    ? q.priceDecimals
    : (isFuture && q.priceTick && q.priceTick < 0.01 ? 3 : 2);
  // The row keeps its last successful price when a refresh fails; mark it so an old
  // quote cannot pass for a fresh one.
  const stale = q.stale === true;

  return el(
    'tr',
    {
      'data-code': code,
      'data-stale': stale ? 'true' : null,
      class: [isActive ? 'active' : null, stale ? 'stale' : null].filter(Boolean).join(' ') || null,
      title: stale ? STALE_QUOTE_TITLE : (isActive ? '点击关闭 K 线' : '点击查看 K 线'),
      // Standalone rows retain their original keyboard interface. In tables,
      // a native button owns the disclosure without nesting other controls.
      role: useChartButton ? null : 'button',
      tabindex: useChartButton ? null : '0',
      'aria-expanded': useChartButton ? null : String(!!isActive),
      on: {
        click: (e) => callbacks.onRowClick && callbacks.onRowClick(code, e),
        keydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON')) return;
            e.preventDefault();
            if (callbacks.onRowClick) callbacks.onRowClick(code, e);
          }
        }
      }
    },
    el('td', { class: 'col-check', 'data-field': 'check' }, checkTarget(checkbox, '选择 ' + displayCode)),
    el('td', { class: 'code', 'data-field': 'code' },
      useChartButton ? chartTrigger(code, displayCode, isActive, callbacks.onRowClick) : displayCode),
    el('td', { class: 'name', 'data-field': 'name' }, q.name || '...'),
    el('td', { class: 'col-sub', 'data-field': 'sub' }, checkTarget(subCheckbox, '订阅 ' + displayCode)),
    el('td', { class: `num ${dir}`, 'data-field': 'price', title: stale ? STALE_QUOTE_TITLE : null },
      formatNumber(q.price, priceDecimals)),
    el('td', { class: `num ${dir}`, 'data-field': 'percent' }, formatPercent(q.changePercent)),
    el('td', { class: 'num', 'data-field': 'open', 'data-label': '开盘 (涨幅)' }, formatPriceWithPercent(q.open, q.openChangePercent)),
    el('td', { class: 'num', 'data-field': 'volume', 'data-label': isFuture ? '成交量' : auction ? '竞价量比' : '量比', title: auction?.title || (isFuture ? '成交量' : '量比') }, auction ? auction.text : isFuture ? (q.volume ? `${Math.round(q.volume).toLocaleString('en-US')}` : '-') : formatNumber(q.volumeRatio)),
    el('td', { class: 'num', 'data-field': 'amount', 'data-label': isFuture ? '持仓量' : '成交额', title: isFuture ? '持仓量' : '成交额' }, isFuture ? (q.openInterest ? `持仓 ${Math.round(q.openInterest).toLocaleString('en-US')}` : '-') : formatAmount(q.amount)),
    el(
      'td',
      { class: 'col-op', 'data-field': 'op' },
      el(
        'button',
        {
          class: 'btn-link', title: '删除', 'aria-label': '删除 ' + displayCode,
          on: {
            click: (e) => {
              e.stopPropagation();
              if (callbacks.onRemove) callbacks.onRemove(code);
            }
          }
        },
        icon('trash')
      )
    )
  );
}

export function renderInlineChartRow(code, options = {}) {
  const {
    chartInstances,
    quotesMap,
    callbacks = {}
  } = options;

  const inst = chartInstances && chartInstances.get(code);
  if (!inst) {
    return el('tr', { 'data-empty-for': code, class: 'chart-row' });
  }
  const q = (quotesMap && typeof quotesMap.get === 'function' ? quotesMap.get(code) : null) || {};
  const tr = el('tr', { class: 'chart-row', 'data-chart-for': code });
  const td = el('td', { colspan: '10', class: 'chart-td' });

  const title = el(
    'div',
    { class: 'chart-inline-header' },
    el('span', { class: 'chart-inline-title' },
      el('strong', {}, q.name || code), el('span', { class: 'chart-inline-code' }, code)),
    el('button', {
      class: 'chart-reload',
      id: `chart-reload-${code}`,
      title: '跳过缓存，从网络强制重新拉取',
      on: {
        click: (e) => {
          e.stopPropagation();
          if (callbacks.onForceReload) callbacks.onForceReload(code);
        }
      }
    }, icon('refresh'), '重新加载'),
    el('button', {
      class: 'chart-close', 'data-focus-key': 'chart-' + code,
      title: '关闭',
      on: {
        click: (e) => {
          e.stopPropagation();
          if (callbacks.onCloseChart) callbacks.onCloseChart(code);
        }
      }
    }, icon('close'), '关闭')
  );

  const tabs = el('div', { class: 'period-tabs' });
  for (const p of Object.keys(PERIODS)) {
    tabs.appendChild(el('button', {
      class: 'period-tab' + (p === inst.period ? ' active' : ''),
      'data-period': p, 'aria-pressed': String(p === inst.period),
      on: {
        click: (e) => {
          e.stopPropagation();
          if (callbacks.onPeriodChange) callbacks.onPeriodChange(p, code);
        }
      }
    }, PERIOD_LABELS[p]));
  }

  const status = el('div', { class: 'chart-status', id: `chart-status-${code}` });
  if (callbacks.onUpdateChartStatus) callbacks.onUpdateChartStatus(code, status);

  const intradayStatus = el('div', { class: 'chart-status', id: `intraday-status-${code}` });
  if (callbacks.onUpdateIntradayStatus) callbacks.onUpdateIntradayStatus(code, intradayStatus);

  const intradayHost = el('div', {
    class: 'intraday-chart-host',
    id: `intraday-chart-host-${code}`
  });

  const host = el('div', {
    class: 'chart-host',
    id: `chart-host-${code}`
  });

  const split = el(
    'div',
    { class: 'chart-split' },
    el(
      'section',
      { class: 'chart-pane chart-pane-intraday', 'aria-label': (q.name || code) + ' 分时图' },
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
    el(
      'section',
      { class: 'chart-pane chart-pane-kline', 'aria-label': (q.name || code) + ' K线图' },
      el('div', { class: 'chart-pane-title' }, 'K线图'),
      status,
      host
    )
  );

  td.appendChild(title);
  td.appendChild(tabs);
  td.appendChild(split);
  tr.appendChild(td);
  return tr;
}

export function updateWatchChartRow(code, options) {
  const row = document.querySelector(`#watch-tbody tr[data-code="${code}"]`);
  if (!row) return;
  setInlineChart(row, options.expandedCodes.has(code) ? renderInlineChartRow(code, options) : null);
}

function buildWatchHead({ watchList, selectedSet, auctionLookup, callbacks = {} }) {
  const hasFuturesInList = watchList.some(isFutureCode);
  const hasAuction = typeof auctionLookup==='function'&&watchList.some(isAuctionStock);
  const hasOtherStock = watchList.some(code => !isFutureCode(code) && !isAuctionStock(code));
  const ratioLabel = hasAuction ? '竞价量比' : '量比';
  const headerRatio = ratioLabel + (hasFuturesInList ? ' / 量' : hasAuction&&hasOtherStock ? ' / 量比' : '');
  return el(
    'thead',
    {},
    el(
      'tr',
      {},
      el('th', { class: 'col-check', 'data-field': 'check', title: '勾选用于批量删除/导出' },
        checkTarget(buildWatchHeaderCheckbox(watchList, selectedSet, callbacks.onSelectAll, callbacks.onSelectNone), '全选或取消全选自选标的')
      ),
      el('th', { class: 'code', 'data-field': 'code' }, '代码'),
      el('th', { class: 'name', 'data-field': 'name' }, '名称'),
      el('th', { class: 'col-sub', 'data-field': 'sub', title: '勾选订阅语音播报与价格提醒' }, '订阅'),
      el('th', { class: 'num', 'data-field': 'price' }, '现价'),
      el('th', { class: 'num', 'data-field': 'percent' }, '涨跌幅'),
      el('th', { class: 'num', 'data-field': 'open' }, '开盘(涨幅)'),
      el('th', { class: 'num', 'data-field': 'volume', title: hasAuction ? 'A股开盘竞价量比（今日/前一交易日）；港美股票仍显示原量比，期货显示成交量。≈为首分钟参考。' : hasFuturesInList ? '股票显示量比，期货显示成交量' : '量比' }, headerRatio),
      el('th', { class: 'num', 'data-field': 'amount', title: hasFuturesInList ? '股票显示成交额，期货显示持仓量' : '成交额' }, hasFuturesInList ? '成交额 / 持仓' : '成交额'),
      el('th', { class: 'col-op', 'data-field': 'op' }, '操作')
    )
  );
}

export function renderTableView(wrap, options = {}) {
  if (!wrap) return;
  const { watchList = [], expandedCodes = new Set(), callbacks = {} } = options;
  const restore = rememberFocus(wrap);
  const existing = wrap.querySelector('#watch-tbody');
  if (!existing) options.beforeRerenderClean?.();
  if (!watchList.length) {
    wrap.replaceChildren(el('div', { class: 'empty' },
      icon('watch'), el('strong', {}, '自选列表空空如也'),
      el('p', {}, '搜索代码、名称或拼音即可添加。多个代码用逗号或空格分隔。'),
      el('button', { on: { click: () => document.getElementById('code-input')?.focus() } }, icon('plus'), '添加第一个标的')
    ));
    return;
  }

  const tbody = existing || el('tbody', { id: 'watch-tbody' });
  // 增删自选只更新有变化的行。保留原有的画布、缩放和键盘焦点。
  const rows = new Map();
  const charts = new Map();
  if (existing) {
    const wanted = new Set(watchList);
    for (const row of Array.from(tbody.rows)) {
      const code = row.dataset.code || row.dataset.chartFor;
      if (!wanted.has(code) || (row.dataset.chartFor && !expandedCodes.has(code))) row.remove();
      else if (row.dataset.code) rows.set(code, row);
      else charts.set(code, row);
    }
  }
  const rowOptions = { ...options, useChartButton: true };
  let cursor = tbody.firstElementChild;
  function place(node) {
    if (node === cursor) cursor = cursor.nextElementSibling;
    else tbody.insertBefore(node, cursor);
  }
  for (const code of watchList) {
    const active = expandedCodes.has(code);
    const row = rows.get(code);
    if (row) {
      updateRowQuoteCells(code, options.quotesMap?.get(code), row, options.auctionLookup);
      row.querySelector('input[data-code]').checked = !!options.selectedSet?.has(code);
      row.querySelector('input[data-code-sub]').checked = !!options.subscribedSet?.has(code);
      if (row.classList.contains('active') !== active) setChartExpanded(row, active);
    }
    place(row || renderRow(code, active, rowOptions));
    if (active) place(charts.get(code) || renderInlineChartRow(code, options));
  }
  const head = buildWatchHead(options);
  if (existing) {
    tbody.parentElement.tHead.replaceWith(head);
  } else {
    wrap.replaceChildren(el('table', { class: 'watch-table', 'aria-label': '自选行情' }, head, tbody));
  }
  callbacks.onAfterMountCharts?.();
  restore();
}

// 一次遍历当前自选行，避免对每个代码从文档起点重新查找。
export function updateWatchQuotes(quotesMap, auctionLookup) {
  for (const row of document.querySelectorAll('#watch-tbody > tr[data-code]')) {
    const code = row.dataset.code;
    updateRowQuoteCells(code, quotesMap.get(code), row, auctionLookup);
  }
}

function setCellText(cell, value) {
  if (cell.textContent !== value) cell.textContent = value;
}

function updateAuctionCell(code, cell, auctionLookup) {
  if (!isAuctionStock(code) || !cell || typeof auctionLookup!=='function') return false;
  const display = openingRatioDisplay(auctionLookup(code));
  if(cell.dataset.label!=='竞价量比')cell.dataset.label='竞价量比';
  setCellText(cell, display.text);
  if (cell.title !== display.title) cell.title = display.title;
  return true;
}

export function updateWatchAuctionRatios(auctionLookup) {
  for (const row of document.querySelectorAll('#watch-tbody > tr[data-code]')) {
    updateAuctionCell(row.dataset.code, row.cells[7], auctionLookup);
  }
}

export function updateRowQuoteCells(code, q, row = document.querySelector(`#watch-tbody tr[data-code="${code}"]`), auctionLookup) {
  if (!row || row.cells.length < 9) return;
  const cells = row.cells;
  const auction = updateAuctionCell(code, cells[7], auctionLookup);
  if (!q) {
    // On logout/opt-out, never leave a licensed cell visible even if the
    // ordinary quote for that row has not yet arrived.
    if(!auction&&isAuctionStock(code)){
      if(cells[7].dataset.label!=='量比')cells[7].dataset.label='量比';if(cells[7].title!=='量比')cells[7].title='量比';setCellText(cells[7],'-');
    }
    return;
  }
  const stale = q.stale === true;
  if (row.classList.contains('stale') !== stale) {
    row.classList.toggle('stale', stale);
    if (stale) {
      row.dataset.stale = 'true';
      cells[4].title = STALE_QUOTE_TITLE;
    } else {
      row.removeAttribute('data-stale');
      cells[4].removeAttribute('title');
    }
    row.title = stale ? STALE_QUOTE_TITLE : (row.classList.contains('active') ? '点击关闭 K 线' : '点击查看 K 线');
  }
  const dir = priceDirection(Number(q.changePercent));
  const isFuture = q.type === 'future' || q.type === 'futures_global' || isFutureCode(code);
  const priceDecimals = Number.isInteger(q.priceDecimals) && q.priceDecimals >= 0
    ? q.priceDecimals
    : (isFuture && q.priceTick && q.priceTick < 0.01 ? 3 : 2);

  // renderRow 的代码与名称位于第 2、3 列，CSS 窄屏重排不改变 DOM 顺序。
  if (q.name && q.name !== cells[2].textContent && row.classList.contains('active')) {
    const chart = row.nextElementSibling;
    const title = chart?.querySelector('.chart-inline-title strong');
    if (title) title.textContent = q.name;
    chart?.querySelector('.chart-pane-intraday')?.setAttribute('aria-label', q.name + ' 分时图');
    chart?.querySelector('.chart-pane-kline')?.setAttribute('aria-label', q.name + ' K线图');
  }
  setCellText(cells[2], q.name || '...');
  setCellText(cells[4], formatNumber(q.price, priceDecimals));
  setCellText(cells[5], formatPercent(q.changePercent));
  const cls = `num ${dir}`;
  if (cells[4].className !== cls) cells[4].className = cls;
  if (cells[5].className !== cls) cells[5].className = cls;
  setCellText(cells[6], formatPriceWithPercent(q.open, q.openChangePercent));
  if (!auction) {
    const label=isFuture?'成交量':'量比';
    if(cells[7].dataset.label!==label)cells[7].dataset.label=label;
    if(cells[7].title!==label)cells[7].title=label;
    setCellText(cells[7], isFuture ? (q.volume ? Math.round(q.volume).toLocaleString('en-US') : '-') : formatNumber(q.volumeRatio));
  }
  setCellText(cells[8], isFuture ? (q.openInterest ? `持仓 ${Math.round(q.openInterest).toLocaleString('en-US')}` : '-') : formatAmount(q.amount));
}
