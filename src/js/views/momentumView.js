import { el, icon, rememberFocus, chartTrigger, checkTarget, setInlineChart } from './ui.js';
// 10 日强势股视图组件与语义化单元格 Patch

import {
  formatNumber,
  formatPercent,
  formatAmount,
  formatCacheAge,
  priceDirection
} from '../format.js';
import { PERIODS, PERIOD_LABELS } from '../kline.js';
import {
  MOMENTUM_LOOKBACK_TRADING_DAYS,
  MOMENTUM_THRESHOLD_PCT,
  computeTenDayMomentum,
  isPulledBack,
  sortMomentumItems,
  getMomentumReasonText
} from '../services/momentumMath.js';

export {
  MOMENTUM_LOOKBACK_TRADING_DAYS,
  MOMENTUM_THRESHOLD_PCT,
  computeTenDayMomentum,
  sortMomentumItems,
  getMomentumReasonText
};


export function buildMomentumHeaderCheckbox(items, selectedCodes, onSelectChange) {
  const codes = (items || []).map((it) => it.code).filter(Boolean);
  const selectedCount = codes.filter((code) => selectedCodes && selectedCodes.has(code)).length;
  const input = el('input', {
    type: 'checkbox',
    id: 'momentum-select-all',
    title: '全选/取消全选强势股',
    checked: codes.length > 0 && selectedCount === codes.length,
    on: {
      click: (e) => e.stopPropagation(),
      change: (e) => {
        if (onSelectChange) onSelectChange(e.target.checked, codes);
      }
    }
  });
  input.indeterminate = selectedCount > 0 && selectedCount < codes.length;
  return input;
}

export function updateMomentumChartRow(code, ctx) {
  const row = document.querySelector(`#momentum-table tr[data-momentum-code="${code}"]`);
  if (!row) return;
  const item = ctx.momentumState.items.find(entry => entry.code === code);
  const expanded = ctx.momentumState.expandedCodes.has(code);
  setInlineChart(row, expanded && item ? renderMomentumChartRow(item, row.cells.length, ctx) : null);
}

export function updateMomentumSubscriptions(subscribed) {
  for (const input of document.querySelectorAll('#momentum-table input[data-momentum-sub]')) {
    input.checked = subscribed.has(input.dataset.momentumSub);
  }
}

export function renderMomentumChartRow(item, colCount, ctx) {
  const {
    momentumState,
    defaultPeriod = '1d',
    onPeriodChange,
    onForceReload,
    onCloseChart
  } = ctx;

  const inst = momentumState.chartInstances && momentumState.chartInstances.get(item.code);
  const period = (inst && inst.period) || defaultPeriod;
  const tabs = el('div', { class: 'period-tabs' });
  for (const [p, label] of Object.entries(PERIOD_LABELS)) {
    if (!PERIODS[p]) continue;
    const btn = el(
      'button',
      {
        class: p === period ? 'active' : '',
        'data-period': p, 'aria-pressed': String(p === period),
        on: { click: () => onPeriodChange && onPeriodChange(item.code, p) }
      },
      label
    );
    tabs.appendChild(btn);
  }

  const reloadBtn = el(
    'button',
    {
      class: 'btn-reload-chart',
      id: `momentum-chart-reload-${item.code}`,
      title: '从网络强制重新拉取',
      on: { click: () => onForceReload && onForceReload(item.code) }
    },
    icon('refresh'), '刷新'
  );

  const closeBtn = el(
    'button',
    {
      class: 'btn-close-chart', 'data-focus-key': 'chart-' + item.code,
      title: '关闭图表',
      'aria-label': `关闭 ${item.name || item.code} 图表`,
      on: { click: () => onCloseChart && onCloseChart(item.code) }
    },
    icon('close')
  );

  const title = el(
    'span',
    { class: 'chart-inline-title' },
    el('strong', {}, item.name || item.code),
    el('span', { class: 'chart-inline-code' }, item.code),
    el('span', { class: 'momentum-reason-pill' }, getMomentumReasonText(item))
  );

  const header = el(
    'div',
    { class: 'chart-inline-header' },
    title,
    tabs,
    reloadBtn,
    closeBtn
  );

  const status = el('div', { class: 'chart-status', id: `momentum-chart-status-${item.code}` });
  const statusParts = [];
  if (inst && inst.loading) statusParts.push('图表加载中...');
  if (inst && inst.error) statusParts.push(`错误: ${inst.error}`);
  if (inst && inst.klineData && !inst.loading && !inst.error) {
    statusParts.push(`${PERIOD_LABELS[period] || period} · ${inst.klineData.items.length} 根`);
  }
  status.textContent = statusParts.join(' · ');
  if (inst && inst.error) status.className = 'chart-status has-error';

  const host = el('div', { class: 'chart-host momentum-chart-host', id: `momentum-chart-host-${item.code}` });
  const pane = el(
    'div',
    { class: 'chart-split momentum-chart-split' },
    el('section', { class: 'chart-pane chart-pane-kline momentum-kline-pane', 'aria-label': (item.name || item.code) + ' 强势股 K线图' },
      el('div', { class: 'chart-pane-title' }, 'K线图'),
      status,
      host
    )
  );

  const td = el('td', { colspan: String(colCount), class: 'chart-td' }, header, pane);
  return el('tr', { class: 'chart-row momentum-chart-row', 'data-chart-for': item.code }, td);
}

export function renderGainCellContent(item) {
  const gainVal = Number(item && item.gainPercent);
  const maxGainVal = Number(item && item.maxGainPercent);
  const pullbackVal = Number(item && item.pullbackPercent);
  const dir = priceDirection(gainVal);
  const mainSpan = el('span', { class: `momentum-gain-main ${dir}` }, formatPercent(gainVal));
  if (Number.isFinite(maxGainVal) && (maxGainVal > gainVal || isPulledBack(item))) {
    const subSpan = el(
      'span',
      {
        class: 'momentum-gain-sub',
        title: `10日最高触及 ${formatPercent(maxGainVal)}，自高点回落 ${formatPercent(pullbackVal)}`
      },
      el('span', {}, '触及 ' + formatPercent(maxGainVal)), ' ',
      el('span', {}, '· 回踩 ' + formatPercent(pullbackVal))
    );
    return el('div', { class: 'momentum-gain-wrap' }, mainSpan, subSpan);
  }
  return mainSpan;
}

export function updateMomentumQuoteCells(code, momentumItems = []) {
  const row = document.querySelector(`tr[data-momentum-code="${code}"]`);
  if (!row) return;
  const item = (momentumItems || []).find((it) => it && it.code === code);
  if (!item) return;
  const allCells = row.querySelectorAll('td');
  if (allCells.length < 11) return;
  const dir = priceDirection(Number(item.changePercent));

  const getCell = (field, fallbackIndex) =>
    row.querySelector(`td[data-field="${field}"]`) || allCells[fallbackIndex];

  const nameCell = getCell('name', 4);
  if (nameCell) nameCell.textContent = item.name || '-';

  const gainCell = getCell('gain', 5);
  if (gainCell) {
    gainCell.innerHTML = '';
    gainCell.appendChild(renderGainCellContent(item));
  }

  const priceCell = getCell('price', 6);
  if (priceCell) priceCell.textContent = formatNumber(item.price);

  const percentCell = getCell('percent', 7);
  if (percentCell) {
    percentCell.textContent = formatPercent(item.changePercent);
    percentCell.className = `num ${dir}`;
  }

  const amountCell = getCell('amount', 8);
  if (amountCell) amountCell.textContent = formatAmount(item.amount);

  const industryCell = getCell('industry', 9);
  if (industryCell) industryCell.textContent = item.industry || '-';
}

export function renderMomentumSectionView(wrap, options = {}) {
  if (!wrap) return;
  const {
    momentumState: s,
    subscribedCodes = new Set(),
    defaultPeriod = '1d',
    beforeRerenderClean,
    callbacks = {}
  } = options;

  const restore = rememberFocus(wrap);
  if (typeof beforeRerenderClean === 'function') {
    beforeRerenderClean();
  }

  wrap.innerHTML = '';
  const statusBits = [];
  if (s.loading || s.serverScanning) statusBits.push(`扫描中 ${s.scanned}/${s.total || '?'}`);
  else if (s.lastUpdate) statusBits.push(`更新于 ${s.lastUpdate.toLocaleTimeString()}`);
  const cacheAge = formatCacheAge(s.generatedAt, s.stale);
  if (cacheAge) statusBits.push(cacheAge);
  if (s.message) statusBits.push(s.message);
  if (s.error) statusBits.push(`错误: ${s.error}`);

  const head = el(
    'header',
    { class: 'momentum-header' },
    el('h2', { class: 'momentum-title', id: 'momentum-title' },
      icon('trend'), '10日强势股', el('span', { class: 'momentum-rule' }, `触及超${MOMENTUM_THRESHOLD_PCT}% · 按冲高排序`)),
    el('div', { class: 'momentum-actions' },
      el(
        'button',
        {
          id: 'momentum-scan', disabled: s.loading || s.serverScanning,
          on: { click: () => callbacks.onScan && callbacks.onScan() }
        },
        '扫描'
      ),
      el(
        'button',
        {
          id: 'momentum-stop', disabled: !s.loading && !s.serverScanning,
          on: { click: () => callbacks.onStop && callbacks.onStop() }
        },
        '停止'
      ),
      s.selectedCodes && s.selectedCodes.size
        ? el('span', { class: 'momentum-status' }, `${s.selectedCodes.size} 已选`)
        : null,
      el('span', { class: 'momentum-status' }, statusBits.join(' · '))
    )
  );
  wrap.appendChild(head);

  const items = sortMomentumItems(s.items, s.pinnedCodes);
  if (!items.length) {
    wrap.appendChild(el('div', { class: 'momentum-empty' }, (s.loading || s.serverScanning) ? '扫描中...' : '暂无结果'));
    restore();
    return;
  }

  const table = el('table', { class: 'momentum-table', id: 'momentum-table', 'aria-label': '10日强势股行情' });
  const colCount = 11;
  table.appendChild(el(
    'thead',
    {},
    el('tr', {},
      el('th', { class: 'col-check', 'data-field': 'check' }, checkTarget(buildMomentumHeaderCheckbox(items, s.selectedCodes, callbacks.onSelectAllChange), '全选或取消全选强势股')),
      el('th', { class: 'code', 'data-field': 'code' }, '代码'),
      el('th', { class: 'name', 'data-field': 'name' }, '名称'),
      el('th', { class: 'col-sub', 'data-field': 'sub', title: '勾选订阅语音播报与价格提醒' }, '订阅'),
      el('th', { class: 'col-pin', 'data-field': 'pin' }, '固定'),
      el('th', {
        class: 'num',
        'data-field': 'gain',
        title: '主数值为当前 10 日累计涨幅；列表按 10 日内最高触及涨幅排序（副行显示触及值与回踩幅度）'
      }, '10日涨幅'),
      el('th', { class: 'num', 'data-field': 'price' }, '现价'),
      el('th', { class: 'num', 'data-field': 'percent' }, '当日涨幅'),
      el('th', { class: 'num', 'data-field': 'amount' }, '成交额'),
      el('th', { class: 'col-industry', 'data-field': 'industry' }, '行业'),
      el('th', { class: 'col-reason', 'data-field': 'reason' }, '异动/原因')
    )
  ));
  const tbody = el('tbody', {});
  for (const item of items) {
    const pinned = s.pinnedCodes.has(item.code);
    const selected = s.selectedCodes && s.selectedCodes.has(item.code);
    const subscribed = subscribedCodes && subscribedCodes.has(item.code);
    const active = s.expandedCodes && s.expandedCodes.has(item.code);
    const dir = priceDirection(Number(item.changePercent));
    tbody.appendChild(el(
      'tr',
      {
        class: [
          pinned ? 'momentum-pinned' : '',
          active ? 'active' : ''
        ].filter(Boolean).join(' '),
        'data-momentum-code': item.code,
        title: active ? '点击关闭 K 线' : '点击查看 K 线',
        on: {
          click: (e) => callbacks.onRowClick && callbacks.onRowClick(item.code, e)
        }
      },
      el('td', { class: 'col-check', 'data-field': 'check' },
        checkTarget(el('input', {
          type: 'checkbox',
          'data-momentum-select': item.code,
          'data-focus-key': 'momentum-select-' + item.code,
          checked: !!selected,
          on: {
            click: (e) => e.stopPropagation(),
            change: (e) => callbacks.onToggleSelect && callbacks.onToggleSelect(item.code, e.target.checked)
          }
        }), '选择 ' + item.code)
      ),
      el('td', { class: 'code', 'data-field': 'code' }, chartTrigger(item.code, item.code, active, callbacks.onRowClick)),
      el('td', { class: 'name', 'data-field': 'name' }, item.name || '-'),
      el('td', { class: 'col-sub', 'data-field': 'sub' },
        checkTarget(el('input', {
          type: 'checkbox',
          'data-momentum-sub': item.code,
          title: '订阅播报/提醒',
          'data-focus-key': 'momentum-sub-' + item.code,
          checked: !!subscribed,
          on: {
            click: (e) => e.stopPropagation(),
            change: (e) => callbacks.onToggleSubscribe && callbacks.onToggleSubscribe(item.code, e.target.checked)
          }
        }), '订阅 ' + item.code)
      ),
      el('td', { class: 'col-pin', 'data-field': 'pin' },
        el('button', {
          'data-focus-key': 'momentum-pin-' + item.code,
          class: 'pin-btn' + (pinned ? ' active' : ''),
          title: pinned ? '取消固定' : '固定',
          'aria-label': pinned ? `取消固定 ${item.name || item.code}` : `固定 ${item.name || item.code}`,
          on: {
            click: (e) => {
              e.stopPropagation();
              if (callbacks.onPinToggle) callbacks.onPinToggle(item.code);
            }
          }
        }, pinned ? '取消固定' : '固定')
      ),
      el('td', { class: 'num momentum-gain-cell', 'data-field': 'gain' }, renderGainCellContent(item)),
      el('td', { class: 'num', 'data-field': 'price' }, formatNumber(item.price)),
      el('td', { class: `num ${dir}`, 'data-field': 'percent' }, formatPercent(item.changePercent)),
      el('td', { class: 'num', 'data-field': 'amount' }, formatAmount(item.amount)),
      el('td', { class: 'momentum-industry', 'data-field': 'industry' }, item.industry || '-'),
      el('td', { class: 'momentum-reason', 'data-field': 'reason', title: item.interpretation || item.reason || '' }, getMomentumReasonText(item))
    ));
    if (active) {
      tbody.appendChild(renderMomentumChartRow(item, colCount, {
        momentumState: s,
        defaultPeriod,
        onPeriodChange: callbacks.onPeriodChange,
        onForceReload: callbacks.onForceReload,
        onCloseChart: callbacks.onCloseChart
      }));
    }
  }
  table.appendChild(tbody);
  wrap.appendChild(el('div', { class: 'momentum-table-wrap' }, table));

  if (typeof callbacks.onAfterMountCharts === 'function') {
    callbacks.onAfterMountCharts();
  }
  restore();
}
