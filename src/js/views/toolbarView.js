import { el, icon } from './ui.js';
import { autoRefreshButtonText, autoRefreshButtonTitle, renderRefreshSelect } from './headerView.js';

export function renderToolbarView({
  autoRefreshEnabled = false,
  getAutoRefreshEnabled = () => autoRefreshEnabled,
  autoRefreshPaused = false,
  refreshInterval,
  refreshOptions,
  handlers = {}
} = {}) {
  const addRow = el('div', { class: 'add-row' },
    el('div', { class: 'search-input-wrap' },
      icon('search'),
      el('input', {
        type: 'text', id: 'code-input', placeholder: '代码、名称或拼音',
        role: 'combobox', 'aria-label': '搜索股票或期货', 'aria-describedby': 'search-help',
        'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'suggest-dropdown',
        'aria-haspopup': 'listbox', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false'
      }),
      el('span', { id: 'search-help', class: 'sr-only' }, '输入代码、名称或拼音，多代码用逗号或空格分隔。上下键选择，回车添加。'),
      el('div', { id: 'suggest-dropdown', class: 'suggest-dropdown', role: 'listbox', 'aria-label': '匹配标的', hidden: true }),
      el('div', { id: 'suggest-live-region', class: 'sr-only', 'aria-live': 'polite', 'aria-atomic': 'true' })
    ),
    el('div', { class: 'add-actions' },
      el('button', { class: 'btn-primary', on: { click: () => handlers.onAdd?.() } }, icon('plus'), '添加')
    )
  );
  const refresh = el('div', { class: 'refresh-actions' },
    el('button', { on: { click: () => handlers.onRefreshNow?.() } }, icon('refresh'), '立即刷新'),
    renderRefreshSelect(refreshInterval, refreshOptions, handlers.onRefreshChange),
    el('button', {
      id: 'auto-refresh-toggle', class: autoRefreshEnabled ? 'btn-ctl-active' : '',
      'aria-pressed': String(autoRefreshEnabled), title: autoRefreshButtonTitle(autoRefreshEnabled, autoRefreshPaused),
      on: { click: () => handlers.onAutoRefreshToggle?.(!getAutoRefreshEnabled()) }
    }, autoRefreshButtonText(autoRefreshEnabled, autoRefreshPaused))
  );
  const exportButton = (scope, format) => {
    const name = scope === 'selected' ? '导出选中' : '导出全部';
    const suffix = format === 'txt' ? '-txt' : '';
    return el('button', {
      id: 'btn-export-' + scope + suffix,
      title: name + (format === 'txt' ? '代码为 TXT（每行纯代码）' : '标的为 CSV（含行情）'),
      on: { click: () => handlers.onExport?.(scope, format) }
    }, name + ' (' + format.toUpperCase() + ')');
  };
  const bulk = el('div', { class: 'list-actions', id: 'list-actions', hidden: true },
    el('div', { class: 'selection-actions' },
      el('button', { on: { click: () => handlers.onSelectAll?.() } }, '全选'),
      el('button', { on: { click: () => handlers.onSelectNone?.() } }, '清空选择'),
      el('button', { class: 'btn-danger', on: { click: () => handlers.onDeleteSelected?.() } }, '删除选中')
    ),
    el('div', { class: 'export-actions' },
      exportButton('selected', 'csv'), exportButton('selected', 'txt'),
      exportButton('all', 'csv'), exportButton('all', 'txt')
    )
  );
  const batch = el('button', {
    class: 'btn-plain', 'aria-controls': bulk.id, 'aria-expanded': 'false',
    on: { click: () => {
      bulk.hidden = !bulk.hidden;
      batch.setAttribute('aria-expanded', String(!bulk.hidden));
    } }
  }, '批量与导出', icon('down'));
  const detail = el('button', {
    class: 'btn-plain details-toggle', 'aria-controls': 'table-wrap', 'aria-expanded': 'false',
    on: { click: () => {
      const table = document.getElementById('table-wrap');
      const expanded = table.classList.toggle('show-details');
      detail.setAttribute('aria-expanded', String(expanded));
    } }
  }, '明细', icon('down'));
  return el('div', { class: 'toolbar' },
    el('div', { class: 'section-heading' },
      el('h2', { id: 'watch-title' }, icon('watch'), '自选监控'),
      detail, batch
    ),
    el('div', { class: 'toolbar-controls' }, addRow, refresh),
    bulk,
    el('div', { class: 'status-bar', id: 'status-bar' })
  );
}
