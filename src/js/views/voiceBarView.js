import { el, icon, rememberFocus } from './ui.js';
// 语音播报控制条视图组件


// `title` is appended last on purpose: inserting it before `onChange` would silently
// remap the callback of every existing caller.
export function renderVoiceScheduleToggle(key, label, checked, disabled = false, onChange, title = '') {
  return el(
    'label',
    { class: 'schedule-toggle' + (checked ? ' active' : ''), title: title || null },
    el('input', {
      type: 'checkbox',
      id: 'schedule-' + key,
      checked: !!checked,
      disabled: !!disabled,
      on: { change: (e) => onChange && onChange(key, e.target.checked) }
    }),
    label
  );
}

export function renderFieldToggle(key, label, index, fields, fieldsOrder, handlers = {}) {
  const checked = !!(fields && fields[key]);
  const order = fieldsOrder || [];
  const isFirst = index === 0;
  const isLast = index === order.length - 1;
  return el(
    'div',
    { class: 'field-toggle' + (checked ? ' active' : '') },
    el(
      'label',
      { class: 'field-toggle-inner', title: '点击切换启用/禁用' },
      el('input', {
        type: 'checkbox',
        checked,
        id: 'voice-field-' + key,
        'data-field': key,
        on: { change: (e) => handlers.onFieldChange && handlers.onFieldChange(key, e.target.checked) }
      }),
      label
    ),
    el(
      'div',
      { class: 'field-order' },
      el(
        'button',
        {
          class: 'field-move',
          type: 'button',
          id: 'voice-up-' + key,
          disabled: isFirst,
          title: '上移',
          'aria-label': `上移 ${label}`,
          on: { click: () => handlers.onMoveField && handlers.onMoveField(key, 'up') }
        },
        icon('up')
      ),
      el(
        'button',
        {
          class: 'field-move',
          type: 'button',
          id: 'voice-down-' + key,
          disabled: isLast,
          title: '下移',
          'aria-label': `下移 ${label}`,
          on: { click: () => handlers.onMoveField && handlers.onMoveField(key, 'down') }
        },
        icon('down')
      )
    )
  );
}

export function updateVoiceHint(subscribedSize = 0) {
  const hint = document.querySelector('#voice-bar .ctl-hint');
  if (hint) {
    hint.textContent = `已订阅 ${subscribedSize} 项`;
  }
}

export function renderVoiceBar(ctx) {
  const {
    container = document.getElementById('voice-bar'),
    voiceState,
    subscribedSize = 0,
    isSpeechSupported = false,
    fieldLabels = {},
    defaultSmartSchedule = {},
    handlers = {}
  } = ctx;

  if (!container) return;
  const restore = rememberFocus(container);
  container.innerHTML = '';
  const speechOK = isSpeechSupported;

  const enabled = voiceState.enabled;
  const toggleBtn = el(
    'button',
    {
      id: 'voice-toggle',
      'aria-pressed': String(enabled),
      'aria-label': enabled ? '⏸ 停用定时语音播报' : '▶ 启用定时语音播报',
      class: enabled ? 'btn-ctl-active' : 'btn-ctl-toggle',
      disabled: !speechOK,
      title: speechOK ? '点击切换定时语音播报' : '当前浏览器不支持语音合成',
      on: { click: () => handlers.onToggleEnabled && handlers.onToggleEnabled(!voiceState.enabled) }
    },
    icon(enabled ? 'pause' : 'play'), enabled ? '停用定时语音播报' : '启用定时语音播报'
  );

  const intervalInput = el('input', {
    type: 'text',
    inputmode: 'numeric',
    id: 'voice-interval',
    value: String(voiceState.interval / 1000),
    disabled: !speechOK,
    placeholder: '5',
    title: '正整数秒；留空启用时默认 5 秒',
    on: {
      input: (e) => {
        const cleaned = e.target.value.replace(/\D+/g, '');
        if (cleaned !== e.target.value) {
          const cursor = e.target.selectionStart;
          e.target.value = cleaned;
          try { e.target.setSelectionRange(cursor - 1, cursor - 1); } catch { /* ignore */ }
        }
      },
      blur: (e) => handlers.onIntervalBlur && handlers.onIntervalBlur(e.target.value),
      keydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (handlers.onIntervalBlur) handlers.onIntervalBlur(e.target.value);
          e.target.blur();
        }
      }
    }
  });

  const volSlider = el('input', {
    type: 'range',
    id: 'voice-volume',
    value: String(voiceState.volume),
    disabled: !speechOK,
    on: { input: (e) => handlers.onVolumeChange && handlers.onVolumeChange(Number(e.target.value)) }
  });
  volSlider.min = '0';
  volSlider.max = '100';
  volSlider.step = '5';

  const testBtn = el(
    'button',
    { on: { click: () => handlers.onTestSpeech && handlers.onTestSpeech() }, disabled: !speechOK },
    '测试声音'
  );

  const row1 = el(
    'div',
    { class: 'ctl-row voice-options' },
    el(
      'label',
      { class: 'ctl-inline' },
      el('span', { class: 'ctl-inline-label' }, '播报间隔'),
      intervalInput,
      el('span', { class: 'ctl-inline-label' }, '秒')
    ),
    el(
      'label',
      { class: 'ctl-inline ctl-volume-wrap' },
      el('span', { class: 'ctl-inline-label' }, '音量'),
      volSlider,
      el('span', { class: 'volume-label', id: 'voice-volume-label' }, `${voiceState.volume}%`)
    )
  );

  const row2 = el(
    'div',
    { class: 'ctl-row voice-fields' },
    el('h3', {}, '播报内容与顺序'),
    ...voiceState.fieldsOrder.map((k, i) =>
      renderFieldToggle(k, fieldLabels[k] || k, i, voiceState.fields, voiceState.fieldsOrder, handlers)
    )
  );

  const smart = voiceState.smartSchedule || defaultSmartSchedule;
  const row3 = el(
    'div',
    { class: 'ctl-row voice-schedule-row' },
    el('h3', {}, '交易时段'),
    renderVoiceScheduleToggle('enabled', '智能交易时段', smart.enabled, false, handlers.onScheduleChange),
    renderVoiceScheduleToggle('pauseLunchBreak', '午休暂停/下午恢复', smart.pauseLunchBreak, !smart.enabled, handlers.onScheduleChange),
    renderVoiceScheduleToggle('autoStopAfterClose', '收盘自动停止', smart.autoStopAfterClose, !smart.enabled, handlers.onScheduleChange),
    renderVoiceScheduleToggle('autoStartAuction', '集合竞价自动开始', smart.autoStartAuction, !smart.enabled, handlers.onScheduleChange),
    // Independent of the smart schedule: dedup stays operable even when the schedule is off.
    // `!== false` keeps a state object written before this key existed rendering as checked.
    renderVoiceScheduleToggle('skipUnchanged', '相同报价不重复播报', voiceState.skipUnchanged !== false, false,
      handlers.onSkipUnchangedChange, '关闭后每轮都完整播报，即使现价和涨幅没有变化')
  );

  container.appendChild(el('div', { class: 'section-heading' },
    el('h2', { id: 'voice-title' }, icon('voice'), '语音播报'),
    el('span', { class: 'ctl-hint', title: '在行情表中勾选订阅' }, `已订阅 ${subscribedSize} 项`)
  ));
  if (!speechOK) {
    container.appendChild(el('div', { class: 'ctl-warn' }, '⚠ 当前浏览器不支持语音合成 (Web Speech API)，相关功能不可用。'));
  }
  container.append(el('div', { class: 'ctl-buttons' }, toggleBtn, testBtn), row1, row2, row3);
  restore();
}
