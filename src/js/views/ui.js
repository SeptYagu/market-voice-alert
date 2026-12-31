// 视图共用的 DOM 构造器。字符串一律作为文本插入。
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'on' && typeof v === 'object') {
      for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    } else if (k === 'checked' && v) {
      node.checked = true;
    } else if (k === 'disabled' && v) {
      node.disabled = true;
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

// Monochrome symbols inherit each theme's foreground. Buttons keep their text names.
const paths = {
  pulse: 'M3 12h3l2-7 4 14 3-11 2 7 2-3h2',
  theme: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-9v18M16 6v12m3-9v6',
  settings: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4v4m8 2v4m-8 2v4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 10a8 8 0 1 0-1 6m1-12v6h-6',
  down: 'm6 9 6 6 6-6',
  up: 'm6 15 6-6 6 6',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  close: 'm6 6 12 12M6 18 18 6',
  voice: 'M4 9h4l5-4v14l-5-4H4zM16 9q3 3 0 6m3-9q5 6 0 12',
  bell: 'M4 17h16l-2-4V9a6 6 0 1 0-12 0v4zm6 3q2 2 4 0',
  play: 'M7 4v16l12-8z',
  pause: 'M8 5v14m8-14v14',
  list: 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  trend: 'm3 17 6-7 4 4 8-10m-7 0h7v7',
  watch: 'M4 18v-5M10 18V6m6 12V9m5 9v-4'
};

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon icon-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.appendChild(path);
  return svg;
}

// Preserve keyboard position when an existing view replaces a control on change.
export function rememberFocus(container) {
  const active = document.activeElement;
  if (!container.contains(active)) return () => {};
  const id = active.id;
  const key = active.dataset.focusKey;
  return () => {
    if (document.activeElement === active && active.isConnected) return;
    const next = id ? document.getElementById(id)
      : key && Array.from(container.querySelectorAll('[data-focus-key]')).find(node => node.dataset.focusKey === key);
    if (!next) return;
    const target = next.disabled ? next.closest('.field-toggle')?.querySelector('input') : next;
    target?.focus({ preventScroll: true });
  };
}

// Keep input labels, pin actions and the chart trigger as siblings. A table row
// acting as a button would flatten the other controls in the accessibility tree.
export function chartTrigger(code, display, expanded, onToggle) {
  return el('button', {
    class: 'chart-trigger', type: 'button', 'aria-expanded': String(!!expanded),
    'aria-label': display + ' 行情图表', 'data-focus-key': 'chart-' + code,
    on: { click(event) { event.stopPropagation(); onToggle?.(code); } }
  }, display);
}

export function setChartExpanded(row, expanded) {
  const trigger = row.querySelector('.chart-trigger');
  row.classList.toggle('active', expanded);
  trigger?.setAttribute('aria-expanded', String(expanded));
  if (!row.classList.contains('stale')) row.title = expanded ? '点击关闭 K 线' : '点击查看 K 线';
}

// 图表行只跟随自己的报价行。关闭按钮被移除时把键盘焦点还给展开按钮。
export function setInlineChart(row, chartRow) {
  setChartExpanded(row, Boolean(chartRow));
  if (chartRow) {
    row.after(chartRow);
  } else {
    const next = row.nextElementSibling;
    if (!next?.classList.contains('chart-row')) return;
    if (next.contains(document.activeElement)) row.querySelector('.chart-trigger')?.focus({ preventScroll: true });
    next.remove();
  }
}

export function checkTarget(input, name) {
  input.setAttribute('aria-label', name);
  return el('label', { class: 'check-target', on: { click: event => event.stopPropagation() } }, input);
}
