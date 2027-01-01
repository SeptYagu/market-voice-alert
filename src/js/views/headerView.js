import { THEME_LABELS } from '../theme.js';
import { el, icon } from './ui.js';

export function autoRefreshButtonText(enabled, paused) {
  if (!enabled) return '开始自动刷新';
  return paused ? '自动刷新已暂停' : '停止自动刷新';
}

export function autoRefreshButtonTitle(enabled, paused) {
  if (!enabled) return '开始自动刷新';
  return paused ? '非交易时段，自动刷新将在开盘后恢复' : '停止自动刷新';
}

export function updateMonitorAutoRefreshButton(enabled, paused) {
  const btn = document.getElementById('auto-refresh-toggle');
  if (!btn) return;
  btn.classList.toggle('btn-ctl-active', enabled);
  btn.setAttribute('aria-pressed', String(enabled));
  btn.title = autoRefreshButtonTitle(enabled, paused);
  btn.textContent = autoRefreshButtonText(enabled, paused);
}

export function renderRefreshSelect(refreshInterval, refreshOptions = [], onRefreshChange) {
  const select = el('select', {
    id: 'refresh-select',
    'aria-label': '行情刷新间隔',
    on: { change: onRefreshChange }
  });
  for (const opt of refreshOptions) {
    const option = el('option', { value: opt.value }, opt.label);
    if (Number(opt.value) === refreshInterval) option.selected = true;
    select.appendChild(option);
  }
  return select;
}

export function updateThemeButton(btn, theme) {
  const name = THEME_LABELS[theme] || theme;
  btn.title = '切换主题，当前为' + name;
  btn.setAttribute('aria-label', btn.title);
  btn.replaceChildren(icon('theme'), el('span', {}, name));
}

export function renderHeaderView({ currentTheme = 'warm', onToggleTheme, settingsButton, route = '#/' } = {}) {
  const theme = el('button', { id: 'theme-toggle', on: { click: onToggleTheme } });
  updateThemeButton(theme, currentTheme);
  const link = (href, label) => el('a', {
    href, class: 'nav-link' + (href === route ? ' active' : ''),
    'data-route': href, 'aria-current': href === route ? 'page' : null
  }, label);

  return el('header', { class: 'app-header' },
    el('h1', {}, el('span', { class: 'brand-mark' }, icon('pulse')), '股票期货监控助手'),
    el('nav', { class: 'app-nav', id: 'app-nav', 'aria-label': '主导航' },
      link('#/', '监控'), link('#/limit-up', '涨停看板'), link('#/hithink','同花顺'), link('/logs.html', '运行日志')
    ),
    el('div', { class: 'header-actions' }, settingsButton, theme)
  );
}
