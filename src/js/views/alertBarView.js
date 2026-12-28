import { el, icon, rememberFocus } from './ui.js';
// 价格阈值提醒控制条视图组件


export function updateAlertHint(subscribedSize = 0) {
  const hint = document.querySelector('#alert-bar .ctl-hint');
  if (hint) {
    hint.textContent = `已订阅 ${subscribedSize} 项`;
  }
}

export function renderAlertBar(ctx) {
  const {
    container = document.getElementById('alert-bar'),
    alertState,
    subscribedSize = 0,
    isNotificationSupported = false,
    notifPermission = 'default',
    handlers = {}
  } = ctx;

  if (!container) return;
  const restore = rememberFocus(container);
  container.innerHTML = '';
  const notifOK = isNotificationSupported;

  const enabled = alertState.enabled;
  const toggleBtn = el(
    'button',
    {
      id: 'alert-toggle',
      'aria-pressed': String(enabled),
      class: enabled ? 'btn-ctl-active' : 'btn-ctl-toggle',
      title: '点击切换价格阈值提醒（达到阈值时语音+通知）',
      on: { click: () => handlers.onToggleEnabled && handlers.onToggleEnabled(!alertState.enabled) }
    },
    icon(enabled ? 'pause' : 'bell'), enabled ? '停用价格提醒' : '启用价格提醒'
  );

  const thresholdInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    id: 'alert-threshold',
    value: String(alertState.threshold),
    placeholder: '5',
    title: '0.1 - 50 之间的数字（允许小数）；留空启用时默认 5',
    on: {
      input: (e) => {
        let cleaned = e.target.value.replace(/[^\d.]/g, '');
        const firstDot = cleaned.indexOf('.');
        if (firstDot >= 0) {
          cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
        }
        if (cleaned !== e.target.value) {
          const cursor = e.target.selectionStart;
          e.target.value = cleaned;
          try { e.target.setSelectionRange(cursor - 1, cursor - 1); } catch { /* ignore */ }
        }
      },
      blur: (e) => handlers.onThresholdBlur && handlers.onThresholdBlur(e.target.value),
      keydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (handlers.onThresholdBlur) handlers.onThresholdBlur(e.target.value);
          e.target.blur();
        }
      }
    }
  });

  const testBtn = el(
    'button',
    {
      on: { click: () => handlers.onTestAlert && handlers.onTestAlert() },
      title: '用第一个订阅标的的当前涨跌幅模拟一次提醒'
    },
    '测试提醒'
  );

  const permBits = [];
  const permissions = { default: '未授权', granted: '已允许', denied: '已拒绝' };
  if (notifOK) {
    permBits.push(
      el('span', { class: 'perm-label ctl-push-right' }, `桌面通知 · ${permissions[notifPermission] || notifPermission}`)
    );
    if (notifPermission !== 'granted') {
      permBits.push(
        el('button', { id: 'alert-request', on: { click: () => handlers.onRequestNotification && handlers.onRequestNotification() } }, '请求通知权限')
      );
    }
  } else {
    permBits.push(
      el('span', { class: 'perm-label ctl-push-right' }, '浏览器不支持桌面通知（仅使用语音）')
    );
  }

  container.append(
    el('div', { class: 'section-heading' },
      el('h2', { id: 'alert-title' }, icon('bell'), '价格提醒'),
      el('span', { class: 'ctl-hint', title: '与语音播报使用同一份订阅' }, `已订阅 ${subscribedSize} 项`)
    ),
    el('div', { class: 'ctl-buttons' }, toggleBtn, testBtn),
    el('label', { class: 'ctl-inline' },
      el('span', { class: 'ctl-inline-label' }, '涨跌幅阈值'),
      '±', thresholdInput, '%'
    ),
    el('div', { class: 'ctl-row permission-row' }, ...permBits)
  );
  restore();
}
