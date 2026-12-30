import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification } from './helpers.js';

for (const alertFirst of [true, false]) {
  for (const disableVoice of [true, false]) {
    test('independent speech switches: ' + (alertFirst ? 'active alert' : 'active quote') +
      (disableVoice ? ', voice off' : ', alerts off'), async ({ page }) => {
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
        window.testCanceled = [];
        tts.setSpeechAdapter({
          speak(u) { window.testSpeech.push(u); },
          cancel() {
            const u = window.testSpeech.at(-1);
            window.testCanceled.push(u.text);
            u.onerror?.();
          }
        });
      });
      await page.locator('#alert-threshold').fill('3');
      const alert = page.locator('#alert-toggle');
      if (alertFirst) {
        await alert.click();
        await page.getByRole('button', { name: '▶ 启用定时语音播报' }).click();
      } else {
        await page.getByRole('button', { name: '▶ 启用定时语音播报' }).click();
        await alert.click();
      }
      const before = await page.evaluate(() => window.testSpeech.map(u => u.text));
      const quote = '合成乙，103.00 元，涨 3.00';
      const triggered = '合成乙 涨幅 3.00，现价 103.00 元';
      expect(before).toEqual([alertFirst ? triggered : quote]);
      if (disableVoice) await page.getByRole('button', { name: '⏸ 停用定时语音播报' }).click();
      else await alert.click();
      const canceled = await page.evaluate(() => window.testCanceled.slice());
      const disableActive = alertFirst !== disableVoice;
      expect(canceled).toEqual(disableActive ? before : []);
      const result = await page.evaluate(async () => {
        const tts = await import('/src/js/tts.js');
        for (let i = 0; i < 3; i++) tts._internal().getCurrentUtterance()?.onend();
        const { state } = (await import('/src/js/app.js'))._internal();
        return { started: window.testSpeech.map(u => u.text), voice: state.voice.enabled,
          alerts: state.alert.enabled, direction: state.alertStates.sh600001?.direction || null,
          queueSize: tts._internal().queue.length };
      });
      expect(result).toEqual({
        started: disableActive ? [...before, disableVoice ? triggered : quote] : before,
        voice: !disableVoice, alerts: disableVoice,
        direction: disableVoice ? 'up' : null, queueSize: 0
      });
    });
  }
}
