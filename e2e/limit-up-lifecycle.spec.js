import { test, expect } from '@playwright/test';
import { setupApiMocks, clearLocalStorage, stubWebSpeech, stubNotification, serverKlineEnvelope } from './helpers.js';
import { LIMIT_UP_BODY, LIMIT_UP_BROKEN_BODY } from './fixtures/limits-up.js';
import { parseAktoolsLimitUpList } from '../src/js/aktoolsApi.js';

test('pool refresh preserves the focused date field when a stock moves to the broken group', async ({ page }) => {
  await clearLocalStorage(page); await stubWebSpeech(page); await stubNotification(page); await setupApiMocks(page);
  const sealed = parseAktoolsLimitUpList(LIMIT_UP_BODY, 'limitUp');
  const broken = parseAktoolsLimitUpList(LIMIT_UP_BROKEN_BODY, 'broken');
  const code = 'sh600519';
  let changed = false;
  await page.route('**/api/cache/limit-up?**', route => route.fulfill({ json: {
    ok: true,
    data: changed ? {
      limitUpItems: sealed.filter(item => item.code !== code),
      brokenItems: [...broken, { ...sealed.find(item => item.code === code), status: 'broken', changePercent: 5 }]
    } : { limitUpItems: sealed, brokenItems: broken }
  } }));
  await page.goto('http://127.0.0.1:5173/#/limit-up');
  const row = page.locator(`tr[data-code="${code}"]`);
  await expect(row).toBeVisible();
  await expect(page.locator(`[data-group="broken"] tr[data-code="${code}"]`)).toHaveCount(0);
  const date = page.locator('#lu-date');
  await date.focus();
  const original = await date.elementHandle();
  const hint = await page.locator('.lu-hint').textContent();
  changed = true;
  await page.evaluate(async () => {
    const app = await import('/src/js/app.js');
    app.limitUpCtrl.stopTimer();
    await app.limitUpCtrl.fetch();
  });
  await expect(page.locator(`[data-group="broken"] tr[data-code="${code}"]`)).toBeVisible();
  await expect(date).toBeFocused();
  expect(await original.evaluate(node => node === document.querySelector('#lu-date'))).toBe(true);
  await expect(page.locator('.lu-hint')).not.toHaveText(hint);
});

test('expanded limit-up chart survives broken/resealed moves and force reload bypasses cache', async ({ page }) => {
  await clearLocalStorage(page); await stubWebSpeech(page); await stubNotification(page); await setupApiMocks(page);
  await page.goto('http://127.0.0.1:5173/#/limit-up');
  const row = page.locator('tr[data-code="sh600519"]');
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator('#lu-chart-host-sh600519 canvas').first()).toBeVisible();
  const result = await page.evaluate(async () => {
    const app = await import('/src/js/app.js');
    const { buildLimitUpGroupsForState } = await import('/src/js/controllers/limitUpController.js');
    app.limitUpCtrl.stopTimer();
    const lu = app._internal().state.limitUp;
    const code = 'sh600519';
    const row = document.querySelector(`tr[data-code="${code}"]`);
    const chart = row.nextElementSibling;
    const ctl = app.limitUpChartMgr.klineCtlMap.get(code);
    lu.items = lu.items.map(item => item.code === code ? { ...item, changePercent: 5 } : item);
    lu.groups = buildLimitUpGroupsForState(lu); app.limitUpCtrl.render();
    const broken = row.closest('[data-group]').dataset.group;
    lu.items = lu.items.map(item => item.code === code ? { ...item, changePercent: 10, limitUpCount: 2 } : item);
    lu.groups = buildLimitUpGroupsForState(lu); app.limitUpCtrl.render();
    return { broken, resealed: row.closest('[data-group]').dataset.group,
      rowSame: row === document.querySelector(`tr[data-code="${code}"]`),
      chartSame: chart === row.nextElementSibling, instanceSame: ctl === app.limitUpChartMgr.klineCtlMap.get(code) };
  });
  expect(result).toEqual({ broken: 'broken', resealed: '2', rowSame: true, chartSame: true, instanceSame: true });
  // The reload button asks the server to bypass its cache.
  const request = page.waitForRequest(req => req.url().includes('/api/cache/kline?') && req.url().includes('force=1'));
  await page.locator('#lu-chart-reload-sh600519').click();
  await request;
  await expect(page.locator('#lu-chart-host-sh600519 canvas').first()).toBeVisible();
});

test('daily chart displays the trading day missing from the server response', async ({ page }) => {
  await clearLocalStorage(page); await stubWebSpeech(page); await stubNotification(page); await setupApiMocks(page);
  await page.route('**/api/cache/kline**', async route => {
    const envelope = serverKlineEnvelope();
    envelope.data.items = envelope.data.items.filter(item => item.time !== '2026-06-05');
    envelope.data.coverage = { requiredDate: '2026-06-05', gap: true };
    await route.fulfill({ json: envelope });
  });
  await page.goto('http://127.0.0.1:5173/#/limit-up');
  await page.locator('tr[data-code="sh600519"]').click();
  await expect(page.locator('#lu-chart-status-sh600519')).toContainText('缺 2026-06-05');
  await expect(page.locator('#lu-chart-host-sh600519 canvas').first()).toBeVisible();
});
