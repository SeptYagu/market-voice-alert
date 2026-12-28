import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { setupApiMocks } from './helpers.js';

test.use({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });

const watch = ['sh600519', 'sz000858', 'sh688981', 'rb2510', 'if0'];
const first = '#watch-tbody tr[data-code="sh600519"]';

test.beforeEach(async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-06-05T14:35:20+08:00'));
  // Register the catch-all first. Only matching local fixtures may answer API calls.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
  });
  await setupApiMocks(page);
  await page.addInitScript(() => {
    window.deviceCalls = [];
    Object.defineProperty(window, 'speechSynthesis', { value: {
      speak() { window.deviceCalls.push('speech'); }, cancel() {}, getVoices() { return []; }
    } });
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'default';
      static async requestPermission() { window.deviceCalls.push('permission'); return 'default'; }
      constructor() { window.deviceCalls.push('notification'); }
    } });
  });
});

async function openWatch(page, codes = watch) {
  await page.addInitScript(list => localStorage.setItem('stock_watch_list', JSON.stringify(list)), codes);
  await page.goto('/#/');
  if (codes.length) await expect(page.locator(first + ' .name')).toHaveText('贵州茅台');
}

async function expectPageFits(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
}

test('报价、强势股及侧栏在切换边界保持对齐，首屏显示主报价', async ({ page }) => {
  await page.route('**/api/cache/momentum/ten-day**', route => route.fulfill({ json: {
    ok: true, source: 'cache', data: { status: 'complete', date: '20260605', items: [
      { code: 'sh688981', name: '中芯国际', gainPercent: 46, maxGainPercent: 50, pullbackPercent: -4,
        price: 52.3, changePercent: 4.6, amount: 1227540000, industry: '半导体', reason: '行业异动' }
    ] }
  } }));
  await openWatch(page);
  await page.locator('#momentum-scan').click();
  await expect(page.locator('.momentum-table td.name')).toHaveText('中芯国际');
  for (const width of [320, 390, 672, 673, 768, 895, 896, 1215, 1216, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expectPageFits(page);
    const geometry = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const watch = rect('.watch-panel');
      const voice = rect('#voice-bar');
      const names = Array.from(document.querySelectorAll('#watch-tbody td.name, .momentum-table td.name'));
      const displaced = [];
      for (const selector of ['.watch-table', '.momentum-table']) {
        for (const th of document.querySelectorAll(selector + ' th[data-field]')) {
          const header = th.getBoundingClientRect();
          if (header.width <= 1) continue;
          const field = th.dataset.field;
          const cell = rect(selector + ' td[data-field="' + field + '"]');
          if (Math.abs(header.right - cell.right) > 1 || Math.abs(header.left - cell.left) > 1) {
            displaced.push(selector + '/' + field);
          }
        }
      }
      return {
        twoColumns: voice.width > 0 && voice.top === watch.top && voice.left > watch.right,
        settings: rect('#settings-toggle').width > 0,
        compact: rect('.details-toggle').width > 0,
        details: rect('#watch-tbody td[data-label]').width > 0,
        aligned: watch.left === rect('#momentum-section').left,
        displaced,
        firstVisible: rect('#watch-tbody tr').bottom <= innerHeight,
        wrapped: names.filter(cell => {
          const text = document.createRange();
          text.selectNodeContents(cell);
          return new Set(Array.from(text.getClientRects(), r => r.top)).size > 1;
        }).map(cell => cell.textContent)
      };
    });
    expect(geometry, width + 'px').toEqual({
      twoColumns: width >= 1216, settings: width < 1216, compact: width <= 672, details: width > 672,
      aligned: true, displaced: [], firstVisible: true, wrapped: []
    });
  }
});

test('长名称可换行，大额现价不拆位，行情中断后保留数值和警示', async ({ page }) => {
  let outage = false;
  await page.route('**/api/tencent**', route => route.fulfill({ status: 200, body: '' }));
  await page.route('**/api/eastmoney/qt/**', route => route.fulfill({ json: { data: {
    f43: outage ? '-' : 12345678, f57: '600519', f58: '合成超长标的名称ABCDEFGHIJKLMN普通股',
    f60: 10000000, f107: 1
  } } }));
  await openWatch(page, []);
  await page.locator('#code-input').fill('sh600519');
  await page.locator('#code-input').press('Enter');
  const row = page.locator(first);
  const cell = row.locator('td[data-field="price"]');
  await expect(cell).toHaveText('123456.78');
  await expect(row.locator('td.name')).toContainText('ABCDEFGHIJKLMN');
  for (const width of [320, 390, 673, 896, 1216, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expectPageFits(page);
    expect(await cell.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return range.getClientRects().length === 1 && text.left >= box.left - 1 && text.right <= box.right + 1;
    }), width + 'px').toBe(true);
  }
  outage = true;
  await page.getByRole('button', { name: '立即刷新' }).click();
  await expect(row).toHaveAttribute('data-stale', 'true');
  await expect(cell).toHaveText('123456.78');
  await expect(page.locator('#status-bar.has-warning')).toContainText('1 项行情未更新');
});

test('窄屏设置复用同一控件，校验、焦点、字段顺序与宽屏切换正常', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWatch(page);
  const toggle = page.locator('#settings-toggle');
  const volume = page.locator('#voice-volume');
  const handle = await volume.elementHandle();
  await toggle.press('Enter');
  const drawer = page.getByRole('dialog', { name: '播报与提醒' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: '关闭播报与提醒' })).toBeFocused();
  await volume.press('ArrowLeft');
  await expect(page.locator('#voice-volume-label')).toHaveText('75%');
  await page.locator('#voice-interval').fill('0');
  await page.locator('#voice-interval').press('Tab');
  await expect(drawer.getByRole('alert')).toContainText('间隔必须是正整数');
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  expect(await handle.evaluate(node => node === document.querySelector('#voice-volume'))).toBe(true);
  await toggle.click();
  await page.locator('#voice-down-name').press('Enter');
  await expect(page.locator('.field-toggle input').first()).toHaveId('voice-field-price');
  await expect(page.locator('#voice-down-name')).toBeFocused();
  await page.locator('#voice-field-price').press('Space');
  await expect(page.locator('#voice-field-price')).not.toBeChecked();
  await expect(page.locator('#voice-field-price')).toBeFocused();
  await page.locator('#alert-threshold').fill('6.5');
  await page.locator('#alert-threshold').press('Tab');
  await page.setViewportSize({ width: 1216, height: 844 });
  await expect(drawer).toBeHidden();
  await expect(page.locator('.settings-rail #alert-threshold')).toHaveValue('6.5');
  await expect(volume).toHaveValue('75');
  await expect(page.locator('body')).not.toHaveClass(/drawer-open/);
  expect(await page.evaluate(() => window.deviceCalls)).toEqual([]);
});

test('缺少原生模态框时可展开设置并用 Escape 返回', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => { window.HTMLDialogElement.prototype.showModal = undefined; });
  await openWatch(page, []);
  await page.locator('.empty button').click();
  await expect(page.locator('#code-input')).toBeFocused();
  await page.locator('#settings-toggle').click();
  await expect(page.locator('#settings-drawer.inline #alert-bar')).toBeVisible();
  await expectPageFits(page);
  await page.locator('#voice-interval').press('Escape');
  await expect(page.locator('#settings-toggle')).toBeFocused();
  await expect(page.locator('#settings-drawer')).toBeHidden();
});

test('词典不可用时可用键盘重试，恢复后只有一层候选列表', async ({ page }) => {
  const dictionary = '**/stock-suggest-dictionary.json*';
  await page.route(dictionary, route => route.fulfill({ status: 503, body: '' }));
  await openWatch(page, []);
  const input = page.getByRole('combobox', { name: '搜索股票或期货' });
  await input.fill('gzmt');
  const retry = page.getByRole('button', { name: '重试' });
  await expect(retry).toBeVisible();
  await input.press('Tab');
  await expect(retry).toBeFocused();
  await page.unroute(dictionary);
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await expect(page.getByRole('listbox')).toHaveCount(1);
  await expect(page.getByRole('option', { name: /贵州茅台/ })).toBeVisible();
  await input.press('Escape');
  await expect(input).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#watch-tbody')).toHaveCount(0);
});

test('日志页沿用主题，窄屏可筛选、键盘横向滚动并返回原自选', async ({ page }) => {
  await page.route('**/api/cache/diagnostics**', route => route.fulfill({ json: {
    version: 'fixture', uptimeSeconds: 120, entries: [
      { time: '2026-06-05T14:30:05+08:00', source: 'upstream', level: 'warning', kind: 'timeout',
        location: '/api/cache/kline', status: 504, count: 2 },
      { time: '2026-06-05T14:31:05+08:00', source: 'browser', level: 'error', kind: 'resource',
        location: '/assets/sample.js', status: 404, count: 1 }
    ]
  } }));
  await openWatch(page);
  await page.locator('#theme-toggle').click();
  await page.locator('#theme-toggle').click();
  await page.getByRole('link', { name: '运行日志' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#entries tr')).toHaveCount(2);
  for (const width of [1041, 1025, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.logs-panel .scroll-hint')).toBeVisible();
    await expectPageFits(page);
  }
  await page.locator('#source').selectOption('upstream');
  await expect(page.locator('#entries tr')).toHaveCount(1);
  await expect(page.locator('#entries')).toContainText('/api/cache/kline');
  const region = page.getByRole('region', { name: '可横向滚动的运行日志' });
  await region.press('ArrowRight');
  await expect.poll(() => region.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await page.getByRole('link', { name: '返回监控' }).click();
  await expect(page.locator(first + ' .name')).toHaveText('贵州茅台');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('键盘操作区分选择、订阅和图表，切换周期和关闭后焦点可寻', async ({ page }) => {
  await openWatch(page);
  const row = page.locator(first);
  await row.getByRole('checkbox', { name: '选择 sh600519' }).press('Space');
  await row.getByRole('checkbox', { name: '订阅 sh600519' }).press('Space');
  await expect(row.locator('input:checked')).toHaveCount(2);
  await expect(page.locator('.chart-row')).toHaveCount(0);
  const trigger = row.getByRole('button', { name: /行情图表/ });
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger).toBeFocused();
  await expect(page.locator('#chart-host-sh600519 canvas').first()).toBeVisible();
  const period = page.locator('.period-tab[data-period="1w"]');
  await period.press('Space');
  await expect(period).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.period-tab[aria-pressed=true]')).toHaveCount(1);
  await page.locator('.chart-close').press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  const refresh = page.locator('#auto-refresh-toggle');
  for (const pressed of ['false', 'true']) {
    await refresh.click();
    await expect(refresh).toHaveAttribute('aria-pressed', pressed);
  }
});

test.describe('触摸视口', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('明细保留持仓量，选中导出 TXT 和 CSV，取消批量删除保留原行', async ({ page }) => {
    await openWatch(page);
    const volume = page.locator('tr[data-code="rb2510"] [data-label="持仓量"]');
    await expect(volume).toBeHidden();
    await page.locator('.details-toggle').tap();
    await expect(volume).toBeVisible();
    await expect(volume).toContainText('1,800,000');
    await page.locator(first + ' .col-check label').tap();
    await page.locator('button[aria-controls="list-actions"]').tap();
    for (const extension of ['txt', 'csv']) {
      const result = page.waitForEvent('download');
      await page.locator(extension === 'txt' ? '#btn-export-selected-txt' : '#btn-export-selected').tap();
      const file = await result;
      expect(file.suggestedFilename()).toMatch(new RegExp('\\.' + extension + '$'));
      const content = (await readFile(await file.path(), 'utf8')).trim();
      if (extension === 'txt') expect(content).toBe('600519');
      else expect(content).toContain('贵州茅台');
      expect(content).not.toContain('000858');
    }
    const remove = page.getByRole('button', { name: '删除选中' });
    await remove.tap();
    await expect(page.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(remove).toBeFocused();
    await expect(page.locator('#watch-tbody tr[data-code]')).toHaveCount(5);
    await expectPageFits(page);
  });

  test('名称可直接展开图表，320px 分时和 K 线按顺序完整显示', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await openWatch(page);
    await page.locator(first + ' .name').tap();
    const intraday = page.locator('.intraday-chart-host');
    const kline = page.locator('.chart-host');
    await expect(page.locator('#intraday-status-sh600519')).toContainText('点');
    await expect(page.locator('#chart-status-sh600519')).toContainText('根');
    for (const host of [intraday, kline]) {
      await expect(host.locator('canvas').first()).toBeVisible();
      const rect = await host.evaluate(el => el.getBoundingClientRect().toJSON());
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(320);
      expect(rect.height).toBe(360);
    }
    await expect.poll(() => page.evaluate(() =>
      document.querySelector('.chart-host').getBoundingClientRect().top -
      document.querySelector('.intraday-chart-host').getBoundingClientRect().bottom
    )).toBeGreaterThan(0);
    await page.locator('.chart-close').tap();
    await expect(kline).toHaveCount(0);
    await expectPageFits(page);
  });

  test('看板排序、固定和滑动后的图表在屏内，主题沿用到监控页', async ({ page }) => {
    await page.goto('/#/limit-up');
    await expect(page.locator('#lu-status')).toContainText('更新于');
    await page.setViewportSize({ width: 320, height: 740 });
    await expect(page.locator('.lu-row .lu-pct').first()).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#theme-toggle').tap();
    await page.locator('#theme-toggle').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const sort = page.locator('[data-group="1"] th.lu-pct');
    await sort.locator('button').press('Enter');
    await expect(sort).toHaveAttribute('aria-sort', 'descending');
    await expect(sort.locator('button')).toBeFocused();
    const row = page.locator('.lu-row[data-code="sh600519"]');
    await row.locator('input').tap();
    await row.locator('.pin-btn').tap();
    await expect(page.locator('[data-group=pinned] .lu-row input')).toBeChecked();
    await row.locator('.chart-trigger').press('Enter');
    await expect(page.locator('#lu-chart-host-sh600519 canvas').first()).toBeVisible();
    const region = page.locator('[data-group=pinned] .lu-group-body');
    await region.focus();
    await row.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    const start = await region.evaluate(el => el.scrollLeft);
    await region.press('ArrowRight');
    await expect.poll(() => region.evaluate(el => el.scrollLeft)).toBeGreaterThan(start);
    const bounds = await page.locator('.lu-chart-content').boundingBox();
    await expect(row.locator('.lu-name')).toBeInViewport({ ratio: 1 });
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await expectPageFits(page);
    await page.locator('.lu-chart-close').tap();
    await expect(row.locator('.chart-trigger')).toHaveAttribute('aria-expanded', 'false');
    await page.locator('a[href="#/"]').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});


test('tight phone and rail boundaries preserve mixed-script name, price legibility and touch widths', async ({ page }) => {
  await openWatch(page);
  const name = page.locator('#watch-tbody td.name').filter({ hasText: '沪深300连续' });
  await expect(name).toBeVisible();
  for (const width of [320, 321, 322, 323, 328, 1216, 1217, 1220, 1248]) {
    await page.setViewportSize({ width, height: 844 });
    const metrics = await page.evaluate(() => {
      const textGeometry = cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const boxes = Array.from(range.getClientRects()).filter(r => r.width > 0);
        const bounds = cell.getBoundingClientRect();
        return {
          oneLine: new Set(boxes.map(r => r.top)).size === 1,
          inside: boxes.length > 0 && boxes.every(r => r.left >= bounds.left - 1 && r.right <= bounds.right + 1)
        };
      };
      const rows = Array.from(document.querySelectorAll('#watch-tbody > tr[data-code]'));
      const target = rows.find(row => row.querySelector('td.name').textContent === '沪深300连续');
      return {
        name: textGeometry(target.querySelector('td.name')),
        priceCells: rows.every(row => {
          const result = textGeometry(row.querySelector('td[data-field="price"]'));
          return result.oneLine && result.inside;
        }),
        touchCells: rows.every(row => ['check', 'sub', 'op'].every(field =>
          row.querySelector('td[data-field="' + field + '"]').getBoundingClientRect().width >= 44)),
        nameSize: getComputedStyle(target.querySelector('td.name')).fontSize,
        priceSize: getComputedStyle(target.querySelector('td[data-field="price"]')).fontSize
      };
    });
    expect(metrics, width + 'px').toEqual({
      name: { oneLine: true, inside: true }, priceCells: true, touchCells: true, nameSize: '14px', priceSize: '15px'
    });
    await expectPageFits(page);
  }
});
