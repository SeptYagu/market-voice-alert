import { test, expect } from '@playwright/test';
import { setupApiMocks, clearLocalStorage, stubWebSpeech, stubNotification, serverKlineEnvelope } from './helpers.js';

for (const surface of ['monitor', 'limit-up']) {
  test(`${surface}: period changes preserve intraday DOM, instance, history and requests`, async ({ page }) => {
    await clearLocalStorage(page);
    await stubWebSpeech(page);
    await stubNotification(page);
    await setupApiMocks(page);
    await page.route('**/api/cache/kline**', route => {
      const minute = new URL(route.request().url()).searchParams.get('period') !== '1d';
      return route.fulfill({ json: serverKlineEnvelope({ rc: 0, data: { code: '600519', market: 1, name: 'fixture',
        klines: [minute ? '2026-06-05 10:00,100,101,102,99,200,20100,0,1' : '2026-06-05,100,101,102,99,200,20100,0,1'] } }) });
    });
    await page.goto(surface === 'monitor' ? '/' : '/#/limit-up');
    if (surface === 'monitor') {
      await page.fill('#code-input', 'sh600519,sz000858');
      await page.press('#code-input', 'Enter');
    }
    const prefix = surface === 'monitor' ? '' : 'lu-';
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible();
    await page.locator(surface === 'monitor' ? 'tr[data-code="sh600519"] td.code' : 'tr[data-code="sh600519"]').click();
    await expect(page.locator(`#${prefix}chart-status-sh600519`)).toContainText('根');
    await expect(page.locator(`#${prefix}intraday-status-sh600519`)).toContainText('点');
    if (surface === 'monitor') {
      await page.locator('tr[data-code="sz000858"] td.code').click();
      await expect(page.locator('#chart-status-sz000858')).toContainText('根');
      await expect(page.locator('#intraday-status-sz000858')).toContainText('点');
    }
    await page.evaluate(async ({ surface, prefix }) => {
      const app = await import('/src/js/app.js');
      const state = app._internal().state;
      state.autoRefreshEnabled = false;
      state.limitUp.autoRefreshEnabled = false;
      app._internal().monitorCtrl.stopTimer(); app.limitUpCtrl.stopTimer();
      const mgr = surface === 'monitor' ? app.monitorChartMgr : app.limitUpChartMgr;
      const inst = mgr.getInst('sh600519');
      inst.manualTradeDate = true;
      await mgr.loadIntraday('sh600519', '2026-06-04');
      const original = mgr.loadIntraday.bind(mgr);
      const saved = { mgr, inst, intraday: inst.intradayData, abort: inst.intradayAbort, loads: 0,
        host: document.getElementById(`${prefix}intraday-chart-host-sh600519`),
        root: document.getElementById(`${prefix}intraday-chart-host-sh600519`).firstElementChild,
        ctl: mgr.intradayCtlMap.get('sh600519'), otherCtl: mgr.klineCtlMap.get('sz000858'),
        otherHost: document.getElementById('chart-host-sz000858') };
      mgr.loadIntraday = (...args) => { saved.loads++; return original(...args); };
      window.periodIsolation = saved;
    }, { surface, prefix });

    const chartRow = page.locator(`tr[data-chart-for="sh600519"]`);
    await chartRow.locator('[data-period="5m"]').click();
    await expect(page.locator(`#${prefix}chart-status-sh600519`)).toContainText('5分');
    await chartRow.locator('[data-period="15m"]').click();
    await expect(page.locator(`#${prefix}chart-status-sh600519`)).toContainText('15分');
    expect(await page.evaluate(({ prefix }) => {
      const s = window.periodIsolation;
      const inst = s.mgr.getInst('sh600519');
      return { sameState: s.inst === inst, date: inst.selectedTradeDate, manual: inst.manualTradeDate,
        sameData: inst.intradayData === s.intraday, sameAbort: inst.intradayAbort === s.abort,
        sameHost: document.getElementById(`${prefix}intraday-chart-host-sh600519`) === s.host,
        sameRoot: s.host.firstElementChild === s.root, sameCtl: s.mgr.intradayCtlMap.get('sh600519') === s.ctl,
        otherSame: s.mgr.klineCtlMap.get('sz000858') === s.otherCtl && document.getElementById('chart-host-sz000858') === s.otherHost,
        loads: s.loads, high: inst.klineData.items.at(-1).high, low: inst.klineData.items.at(-1).low };
    }, { prefix })).toEqual({ sameState: true, date: '2026-06-04', manual: true, sameData: true,
      sameAbort: true, sameHost: true, sameRoot: true, sameCtl: true, otherSame: true, loads: 0, high: 102, low: 99 });
  });
}

test('日K初载和监控刷新都不能把往日行情合入新交易日', async ({ page }) => {
  await clearLocalStorage(page);
  await stubWebSpeech(page);
  await stubNotification(page);
  await setupApiMocks(page);
  await page.clock.setFixedTime(new Date('2026-12-21T10:30:00+08:00'));
  let mode = 'old';
  const code = 'sh600519';
  await page.route('**/api/tencent**', route => {
    if (mode === 'failed') return route.fulfill({ status: 502 });
    const f = Array(52).fill('');
    [f[1], f[2], f[3], f[4], f[5], f[6], f[30], f[33], f[34], f[35]] =
      ['fixture', '600519', mode === 'old' ? 9.8 : 10.4, 10, 9.9, 28000,
        (mode === 'old' ? '20261218' : '20261221') + '103000', 10.5, 9.61, '1/28000/280000'];
    return route.fulfill({ body: 'v_sh600519="' + f.join('~') + '";' });
  });
  await page.route('**/api/eastmoney/qt/**', route => route.fulfill({ status: 502 }));
  await page.route('**/api/cache/kline**', route => route.fulfill({ json: serverKlineEnvelope({
    rc: 0, data: { code: '600519', market: 1, name: 'fixture',
      klines: ['2026-12-18,10,10.1,10.5,9.95,2000,20000,0,1',
        '2026-12-21,10.2,10.3,10.5,10.15,3200,32000,0,1'] }
  }) }));
  await page.goto('/');
  await page.fill('#code-input', code);
  await page.press('#code-input', 'Enter');
  const row = page.locator('tr[data-code="sh600519"]');
  await expect(row.locator('[data-field="price"]')).toHaveText('9.80');
  await page.evaluate(async () => {
    const app = await import('/src/js/app.js');
    app._internal().state.autoRefreshEnabled = false;
    app._internal().monitorCtrl.stopTimer();
  });
  await row.locator('td.code').click();
  await expect(page.locator('#chart-status-sh600519')).toContainText('根');
  await expect(page.locator('#chart-host-sh600519 canvas').first()).toBeVisible();
  const snapshot = () => page.evaluate(async code => {
    const { monitorChartMgr } = await import('/src/js/app.js');
    const inst = monitorChartMgr.getInst(code);
    const b = inst.klineData.items.at(-1);
    return [b.time, b.close, b.low, b.volume];
  }, code);
  const original = ['2026-12-21', 10.3, 10.15, 3200];
  const refresh = page.getByRole('button', { name: /立即刷新/ });
  expect(await snapshot()).toEqual(original);
  await refresh.click();
  await expect(row.locator('[data-field="price"]')).toHaveText('9.80');
  expect(await snapshot()).toEqual(original);
  mode = 'failed';
  await refresh.click();
  await expect(row).toHaveAttribute('data-stale', 'true');
  expect(await snapshot()).toEqual(original);
  mode = 'current';
  await refresh.click();
  await expect(row.locator('[data-field="price"]')).toHaveText('10.40');
  await expect.poll(snapshot).toEqual(['2026-12-21', 10.4, 9.61, 28000]);
  await expect(row).not.toHaveAttribute('data-stale', 'true');
});
