import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification } from './helpers.js';

for (const alertFirst of [true, false]) {
  test('threshold alert and scheduled quote share a symbol: ' + (alertFirst ? 'alert first' : 'quote first'), async ({ page }) => {
    await page.clock.install({ time: new Date('2026-06-05T10:35:00+08:00') });
    await clearLocalStorage(page); await setupApiMocks(page); await stubNotification(page);
    await page.addInitScript(() => { window.Worker = undefined; });
    await page.goto('/');
    await expect.poll(() => page.evaluate(async () => {
      const { state } = (await import('/src/js/app.js'))._internal();
      return !state.loading && state.tradingDates.length > 0;
    })).toBe(true);
    await page.evaluate(async () => {
      const { state } = (await import('/src/js/app.js'))._internal();
      const tts = await import('/src/js/tts.js');
      state.autoRefreshEnabled = false;
      state.notifPermission = 'denied';
      state.subscribed = new Set(['sh600001']);
      state.quotes = new Map([['sh600001', { code: 'sh600001', name: '合成乙', price: 103, changePercent: 3 }]]);
      window.testSpeech = [];
      tts.setSpeechAdapter({ speak(u) { window.testSpeech.push(u); }, cancel() {} });
      tts.speak('进行中');
      tts.speak('无关普通报价', { code: 'other' });
    });
    await page.locator('#alert-threshold').fill('3');
    const alert = page.locator('#alert-toggle');
    const voice = page.getByRole('button', { name: '▶ 启用定时语音播报' });
    if (alertFirst) { await alert.click(); await voice.click(); }
    else { await voice.click(); await alert.click(); }
    const heard = await page.evaluate(() => {
      // Drain through the device callbacks, not the queue's internal representation.
      for (let i = 0; i < 4; i++) window.testSpeech[i]?.onend();
      return window.testSpeech.map(u => u.text);
    });
    expect(heard).toEqual(['进行中', '合成乙 涨幅 3.00，现价 103.00 元', '无关普通报价', '合成乙，103.00 元，涨 3.00']);
  });
}
