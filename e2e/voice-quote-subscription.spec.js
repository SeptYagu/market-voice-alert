import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification } from './helpers.js';

const A = 'sh600001';
const B = 'sh600002';

function tencent(code, pct, previousClose) {
  const f = Array(60).fill('');
  f[0] = '1'; f[1] = code === A ? 'FixtureA' : 'FixtureB'; f[2] = code.slice(2);
  f[3] = '103'; f[4] = previousClose; f[31] = '3'; f[32] = pct;
  f[30] = '20260605103500';
  return 'v_' + code + '="' + f.join('~') + '";';
}

async function ready(page) {
  await expect.poll(() => page.evaluate(async () => {
    const { state, monitorCtrl } = (await import('/src/js/app.js'))._internal();
    return !state.loading && !monitorCtrl.inspect().inFlight && state.tradingDates.length > 0;
  })).toBe(true);
}
async function setup(page, getPercent, codes, getPreviousClose = () => '100') {
  await page.clock.install({ time: new Date('2026-06-05T10:35:00+08:00') });
  await clearLocalStorage(page); await setupApiMocks(page); await stubNotification(page);
  await page.addInitScript(() => { window.Worker = undefined; });
  await page.route('**/api/tencent**', route => route.fulfill({
    status: 200, contentType: 'application/javascript',
    body: codes.map(code => tencent(code, getPercent(), getPreviousClose())).join('\n')
  }));
  await page.goto('/');
  await ready(page);
  await page.evaluate(async () => {
    const { state } = (await import('/src/js/app.js'))._internal();
    state.autoRefreshEnabled = false;
    state.notifPermission = 'denied';
  });
  await page.fill('#code-input', codes.join(','));
  await page.press('#code-input', 'Enter');
  for (const code of codes) {
    await expect(page.locator(`tr[data-code="${code}"] [data-field="price"]`)).toHaveText('103.00');
    await page.locator(`input[data-code-sub="${code}"]`).check();
    await ready(page);
  }
  await page.locator('#alert-threshold').fill('2');
}

test('missing Tencent percentage neither announces flat nor retriggers a held threshold', async ({ page }) => {
  let pct = '3', previousClose = '100';
  await setup(page, () => pct, [A], () => previousClose);
  await page.evaluate(async () => {
    const tts = await import('/src/js/tts.js');
    window.testSpoken = [];
    tts.setSpeechAdapter({ speak(u) { window.testSpoken.push(u.text); u.onend(); }, cancel() {} });
  });
  await page.getByRole('button', { name: '▶ 启用定时语音播报' }).click();
  await page.locator('#alert-toggle').click();
  const first = await page.evaluate(() => window.testSpoken.slice());
  expect(first).toHaveLength(2);
  const refresh = async () => {
    await page.evaluate(async () => (await import('/src/js/app.js'))._internal().monitorCtrl.refresh());
    await ready(page);
    await page.clock.runFor(6000);
  };
  for (const raw of ['', '-', '3']) {
    pct = raw;
    await refresh();
    expect(await page.evaluate(() => window.testSpoken.slice())).toEqual(first);
    expect(await page.evaluate(async () => (await import('/src/js/app.js'))._internal().state.quotes.get('sh600001').changePercent)).toBe(3);
  }
  pct = '-'; previousClose = '0';
  await refresh();
  expect(await page.evaluate(() => window.testSpoken.slice())).toEqual(first);
  await expect(page.locator('tr[data-code="sh600001"] [data-field="percent"]')).toHaveText('-');
  pct = '3'; previousClose = '100';
  await refresh();
  expect(await page.evaluate(() => window.testSpoken.slice())).toEqual(first);
  pct = '0'; // an explicit provider zero is authoritative
  await refresh();
  expect(await page.evaluate(() => window.testSpoken.at(-1))).toContain('持平');
  pct = '3';
  await refresh();
  expect((await page.evaluate(() => window.testSpoken)).filter(text => text.includes('涨幅 3.00'))).toHaveLength(2);
});

for (const activeA of [false, true]) {
  test('unsubscribe removes both voice types and does not poison resubscribe: ' + (activeA ? 'active symbol' : 'waiting symbol'), async ({ page }) => {
    await setup(page, () => '3', [A, B]);
    await page.evaluate(async activeA => {
      const tts = await import('/src/js/tts.js');
      window.testUtterances = [];
      window.testCanceled = [];
      tts.setSpeechAdapter({
        speak(u) { window.testUtterances.push(u); },
        cancel() {
          const u = window.testUtterances.at(-1);
          if (u) { window.testCanceled.push(u.text); u.onerror?.(); }
        }
      });
      if (!activeA) tts.speak('Independent speech');
    }, activeA);
    await page.getByRole('button', { name: '▶ 启用定时语音播报' }).click();
    await page.locator('#alert-toggle').click();
    const sub = page.locator('input[data-code-sub="sh600001"]');
    const first = await page.evaluate(() => window.testUtterances[0].text);
    expect(first).toBe(activeA ? 'FixtureA，103.00 元，涨 3.00' : 'Independent speech');
    await sub.uncheck();
    const after = await page.evaluate(async activeA => {
      const tts = await import('/src/js/tts.js');
      if (activeA) window.testUtterances[0].onend(); // late native completion
      while (tts._internal().getCurrentUtterance()) tts._internal().getCurrentUtterance().onend();
      return { started: window.testUtterances.map(u => u.text), canceled: window.testCanceled.slice() };
    }, activeA);
    expect(after).toEqual({
      started: [first, 'FixtureB 涨幅 3.00，现价 103.00 元', 'FixtureB，103.00 元，涨 3.00'],
      canceled: activeA ? [first] : []
    });
    await sub.check();
    await ready(page);
    await page.evaluate(async () => {
      const tts = await import('/src/js/tts.js');
      while (tts._internal().getCurrentUtterance()) tts._internal().getCurrentUtterance().onend();
    });
    await page.clock.runFor(6000);
    const repeated = await page.evaluate(async () => {
      const tts = await import('/src/js/tts.js');
      while (tts._internal().getCurrentUtterance()) tts._internal().getCurrentUtterance().onend();
      return window.testUtterances.map(u => u.text);
    });
    expect(repeated.slice(after.started.length)).toEqual([
      'FixtureA 涨幅 3.00，现价 103.00 元', 'FixtureA，103.00 元，涨 3.00'
    ]);
  });
}
