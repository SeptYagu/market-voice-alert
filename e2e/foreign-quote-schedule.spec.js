import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification } from './helpers.js';

for (const [code, iso] of [
  ['hk00700', '2026-09-09T15:30:00+08:00'],
  ['usAAPL', '2026-12-21T12:00:00-05:00']
]) {
  test(`${code} outside mainland hours polls and automatically announces new prices`, async ({ page }) => {
    await page.clock.install({ time: new Date(iso) });
    await clearLocalStorage(page);
    await setupApiMocks(page);
    await stubNotification(page);
    await page.addInitScript(code => {
      window.Worker = undefined; // use Playwright's controlled clock for voice ticks
      localStorage.setItem('stock_watch_list', JSON.stringify([code]));
      localStorage.setItem('subscribed_codes', JSON.stringify([code]));
      localStorage.setItem('app_settings', JSON.stringify({ refreshInterval: 3000 }));
    }, code);
    let price = 100, calls = 0;
    await page.route('**/api/tencent**', route => {
      calls++;
      const f = Array(52).fill('');
      [f[1], f[2], f[3], f[4], f[5], f[6]] = ['fixture', code.slice(2), price, 100, 100, 100];
      const symbol = code.startsWith('hk') ? 'r_' + code : code;
      return route.fulfill({ body: 'v_' + symbol + '="' + f.join('~') + '";' });
    });
    await page.goto('/');
    const row = page.locator(`tr[data-code="${code}"]`);
    await expect(row.locator('[data-field="price"]')).toHaveText('100.00');
    await expect.poll(() => page.evaluate(async () => {
      const app = (await import('/src/js/app.js'))._internal();
      return !app.state.loading && app.state.tradingDates.length > 0 && app.monitorCtrl.inspect().pollTimerAlive;
    })).toBe(true);
    await page.evaluate(async () => {
      const tts = await import('/src/js/tts.js');
      window.fixtureSpoken = [];
      tts.setSpeechAdapter({
        speak(u) { window.fixtureSpoken.push(u.text); u.onend?.(); },
        cancel() {}
      });
    });
    await page.getByRole('button', { name: /启用定时语音播报/ }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSpoken.some(text => text.includes('100.00')))).toBe(true);
    const before = calls;
    price = 105;
    await page.clock.runFor(7000);
    await expect(row.locator('[data-field="price"]')).toHaveText('105.00');
    expect(calls).toBeGreaterThan(before);
    await page.clock.runFor(5500);
    await expect.poll(() => page.evaluate(() => window.fixtureSpoken.some(text => text.includes('105.00')))).toBe(true);
  });
}
