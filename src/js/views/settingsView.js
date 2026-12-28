import { el, icon } from './ui.js';

// Move the same live controls into a native modal on compact displays. Browsers
// without showModal use an in-flow disclosure, never a simulated modal.
export function createSettingsView() {
  const controls = el('div', { class: 'settings-content' },
    el('section', { class: 'ctl-bar panel', id: 'voice-bar', 'aria-labelledby': 'voice-title' }),
    el('section', { class: 'ctl-bar panel', id: 'alert-bar', 'aria-labelledby': 'alert-title' })
  );
  const rail = el('aside', { class: 'settings-rail', 'aria-label': '播报与提醒' }, controls);
  const closeButton = el('button', {
    type: 'button', 'aria-label': '关闭播报与提醒', on: { click: close }
  }, icon('close'));
  const drawer = el('dialog', { id: 'settings-drawer', 'aria-labelledby': 'settings-title' },
    el('header', { class: 'drawer-header' }, el('h2', { id: 'settings-title' }, '播报与提醒'), closeButton)
  );
  const modal = typeof drawer.showModal === 'function';
  const button = el('button', {
    type: 'button', id: 'settings-toggle', 'aria-controls': drawer.id, 'aria-expanded': 'false',
    'aria-haspopup': modal ? 'dialog' : null, on: { click: toggle }
  }, icon('settings'), '播报与提醒');

  function close() {
    if (!drawer.hasAttribute('open')) return;
    const current = document.activeElement;
    if (modal) drawer.close();
    else drawer.removeAttribute('open');
    rail.appendChild(controls);
    document.body.classList.remove('drawer-open');
    button.setAttribute('aria-expanded', 'false');
    window.removeEventListener('resize', onResize);
    window.removeEventListener('hashchange', close);
    if (button.isConnected && button.offsetWidth) button.focus();
    else if (controls.isConnected && controls.contains(current)) current.focus({ preventScroll: true });
  }
  function onResize() {
    if (!button.offsetWidth) close();
  }
  function toggle() {
    if (drawer.hasAttribute('open')) return close();
    drawer.appendChild(controls);
    if (modal) {
      drawer.showModal();
      document.body.classList.add('drawer-open');
    } else {
      drawer.classList.add('inline');
      drawer.setAttribute('open', '');
    }
    button.setAttribute('aria-expanded', 'true');
    closeButton.focus();
    window.addEventListener('resize', onResize);
    window.addEventListener('hashchange', close);
  }
  drawer.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  drawer.addEventListener('keydown', event => {
    if (!modal && event.key === 'Escape') close();
  });
  drawer.addEventListener('click', event => {
    if (event.target === drawer && event.clientX < drawer.getBoundingClientRect().left) close();
  });

  return { button, drawer, rail };
}
