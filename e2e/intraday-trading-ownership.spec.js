import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification, stubWebSpeech } from './helpers.js';

for (const cfg of [
  { code: 'sh600519', date: '2026-12-21', previous: '2026-12-18', calendar: ['2026-12-18','2026-12-21'],
    instant: '2026-12-21T10:29:00+08:00', stamp: '20261221102900', next: '2026-12-21T10:31:00+08:00', nextStamp: '20261221103100', manual: false },
  { code: 'hk00700', date: '2027-02-05', previous: '2027-02-04', calendar: ['2027-02-04','2027-02-15'],
    instant: '2027-02-05T10:30:00+08:00', stamp: '20270205103000', next: '2027-02-05T10:32:00+08:00', nextStamp: '20270205103200', manual: false },
  { code: 'usAAPL', date: '2026-12-21', previous: '2026-12-18', calendar: ['2026-12-18','2026-12-21','2026-12-22'],
    instant: '2026-12-21T23:59:00+08:00', stamp: '20261221105900', next: '2026-12-22T00:01:00+08:00', nextStamp: '20261221110100', manual: true },
  { code: 'usAAPL', date: '2026-07-07', previous: '2026-07-06', calendar: ['2026-07-06','2026-07-07','2026-07-08'],
    instant: '2026-07-07T23:59:00+08:00', stamp: '20260707115900', next: '2026-07-08T00:01:00+08:00', nextStamp: '20260707120100', manual: false }
]) {
  test(cfg.date + ' ' + cfg.code + ' uses exchange date for the actual live chart across calendar boundaries', async ({ page }) => {
    await clearLocalStorage(page);
    await setupApiMocks(page);
    await stubNotification(page);
    await stubWebSpeech(page);
    const now = instant => new Date(instant);
    const wallMinute = instant => Math.floor((now(instant).getTime() + 8 * 3600000) / 60000) * 60;
    let stamp = cfg.stamp, price = 99, lastTime = wallMinute(cfg.instant) - 60;
    const calls = [];
    await page.clock.setFixedTime(now(cfg.instant));
    await page.route('**/api/cache/calendar/trade-dates**', route => route.fulfill({
      json: { ok: true, data: { dates: cfg.calendar } }
    }));
    await page.route('**/api/tencent**', route => {
      const f = Array(52).fill('');
      [f[1], f[2], f[3], f[4], f[5], f[6], f[30]] = ['fixture', cfg.code.slice(2), price, 100, 100, 220, stamp];
      return route.fulfill({ body: 'v_' + (cfg.code.startsWith('hk') ? 'r_' : '') + cfg.code + '="' + f.join('~') + '";' });
    });
    await page.route('**/api/eastmoney/qt/**', route => route.fulfill({ status: 502 }));
    await page.route('**/api/cache/kline**', route => route.fulfill({
      json: { ok: true, data: { code: cfg.code, name: 'fixture',
        items: [{ time: cfg.previous, open: 100, high: 110, low: 98, close: 105, volume: 100 }] } }
    }));
    const point = (time, close) => ({ time, close, open: close, high: close, low: close, preClose: 100, volume: 100 });
    const historical = point(Date.parse(cfg.previous + 'T' + (cfg.code.startsWith('us') ? '23:00:00' : '10:00:00') + 'Z') / 1000, 105);
    await page.route('**/api/cache/intraday**', route => {
      const url = new URL(route.request().url());
      const target = url.searchParams.get('date');
      const live = url.searchParams.get('allowLatestTickSource') !== '0';
      calls.push([target, live]);
      const items = target === cfg.date && live ? [point(lastTime, 110)] : target === cfg.previous ? [historical] : [];
      return route.fulfill({ json: { ok: true, data: { code: cfg.code, date: target, items } } });
    });
    await page.goto('/');
    await page.fill('#code-input', cfg.code);
    await page.press('#code-input', 'Enter');
    const row = page.locator('tr[data-code="' + cfg.code + '"]');
    await expect(row.locator('[data-field="price"]')).toHaveText('99.00');
    await expect.poll(() => page.evaluate(async () => (await import('/src/js/app.js'))._internal().state.tradingDates)).toEqual(cfg.calendar);
    await page.evaluate(async () => {
      const { state, monitorCtrl } = (await import('/src/js/app.js'))._internal();
      state.autoRefreshEnabled = false; monitorCtrl.stopTimer();
    });
    await row.locator('td.code').click();
    await expect(page.locator('#intraday-chart-host-' + cfg.code + ' canvas').first()).toBeVisible();
    await expect(page.locator('#intraday-status-' + cfg.code)).toContainText(cfg.date + ' · 2 点');
    const read = () => page.evaluate(async code => {
      const mgr = (await import('/src/js/app.js')).monitorChartMgr;
      const inst = mgr.getInst(code);
      return [inst.selectedTradeDate, inst.manualTradeDate, inst.intradayData?.items.map(p => [p.time, p.close])];
    }, cfg.code);
    expect(calls).toContainEqual([cfg.date, true]);
    expect(await read()).toEqual([cfg.date, false, [[lastTime, 110], [lastTime + 60, 99]]]);
    if (cfg.manual) await page.evaluate(async ([code, date]) => {
      (await import('/src/js/app.js')).monitorChartMgr.handleKlineBarClick(code, date);
    }, [cfg.code, cfg.date]);
    const refresh = page.getByRole('button', { name: /立即刷新/ });
    await page.clock.setFixedTime(now(cfg.next));
    lastTime = wallMinute(cfg.next) - 60;
    stamp = cfg.nextStamp; price = 101;
    const before = calls.length;
    await refresh.click();
    await expect.poll(() => calls.length).toBeGreaterThan(before);
    expect(calls.at(-1)).toEqual([cfg.date, true]);
    await expect.poll(read).toEqual([cfg.date, cfg.manual, [[lastTime, 110], [lastTime + 60, 101]]]);

    // A quote received on a later minute can still carry the preceding minute's
    // update stamp. Only the separately re-fetched minute series should advance.
    const delayedAt = new Date(now(cfg.next).getTime() + 120000);
    await page.clock.setFixedTime(delayedAt);
    lastTime += 120; price = 103; // keep the preceding quote timestamp
    const delayedCount = calls.length;
    await refresh.click();
    await expect(row.locator('[data-field="price"]')).toHaveText('103.00');
    await expect.poll(() => calls.length).toBeGreaterThan(delayedCount);
    await expect.poll(read).toEqual([cfg.date, cfg.manual, [[lastTime, 110]]]);

    // A click on a different historical daily bar stays there through live quote refresh.
    await page.evaluate(async ([code, previous]) => {
      (await import('/src/js/app.js')).monitorChartMgr.handleKlineBarClick(code, previous);
    }, [cfg.code, cfg.previous]);
    await expect.poll(read).toEqual([cfg.previous, true, [[historical.time, historical.close]]]);
    const count = calls.length;
    await page.clock.setFixedTime(new Date(now(cfg.next).getTime() + 240000));
    price = 102;
    await refresh.click();
    await expect(row.locator('[data-field="price"]')).toHaveText('102.00');
    expect(await read()).toEqual([cfg.previous, true, [[historical.time, historical.close]]]);
    expect(calls.length).toBe(count);
  });
}
