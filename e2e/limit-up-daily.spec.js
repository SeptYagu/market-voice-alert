import { test, expect } from '@playwright/test';
import { setupApiMocks, stubWebSpeech, stubNotification } from './helpers.js';

const code = 'sh600850';
const today = '2026-12-31';
const item = { code, name: '测试股票', price: 18.65, changePercent: 10.03, limitUpCount: 2,
  firstLimitTime: '09:30', lastLimitTime: '09:30', breakCount: 0, industry: '测试' };
const daily = Array.from({ length: 80 }, (_, i) => ({
  time: new Date(Date.parse(today) - (80 - i) * 86400000).toISOString().slice(0, 10),
  open: 15.99, high: 16.95, low: 15.60, close: 16.95, volume: 271238
}));

function quote(stamp) {
  const f = Array(52).fill('');
  Object.assign(f, { 1: 'Test', 2: '600850', 3: 18.65, 4: 16.95, 5: 18.63, 6: 340503,
    30: stamp, 31: 1.7, 32: 10.03, 33: 18.65, 34: 18.21, 35: '18.65/340503/634114556' });
  return 'v_sh600850="' + f.join('~') + '";';
}

// 竞价结束与 09:30 之间应有一列贯穿价格和成交量区域的短划线。
async function hasAuctionDivider(host) {
  return host.evaluate(node => {
    const canvas = [...node.querySelectorAll('canvas')].sort((a, b) => b.width - a.width)[0];
    if (!canvas?.width || !canvas.height) return false;
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    for (let x = Math.floor(width * 0.035); x < width * 0.055; x++) {
      let transitions = 0;
      for (let y = 1; y < height; y++) {
        const p = (y * width + x) * 4;
        if (Math.abs(data[p] - data[p - 4 * width]) > 8) transitions++;
      }
      if (transitions > 60) return true;
    }
    return false;
  });
}

// 昨收价 0 轴应以主题文字色画成贯穿价格绘图区的独立横虚线；不要与普通网格同色。
async function hasVisibleZeroLine(host) {
  return host.evaluate(async node => {
    const { getChartThemeColors } = await import('/src/js/chart.js');
    const textColors = ['warm', 'light', 'dark'].map(theme => {
      const hex = getChartThemeColors(theme).text.slice(1);
      return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    });
    const canvas = [...node.querySelectorAll('canvas')].sort((a, b) => b.width - a.width)[0];
    if (!canvas?.width || !canvas.height) return false;
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const start = Math.floor(width * 0.12);
    const end = Math.ceil(width * 0.88);
    for (let y = Math.floor(height * 0.22); y < height * 0.68; y++) {
      let hits = 0;
      for (let x = start; x < end; x++) {
        const p = (y * width + x) * 4;
        if (data[p + 3] === 255 && textColors.some(rgb =>
          rgb.every((v, i) => Math.abs(v - data[p + i]) <= 2))) hits++;
      }
      if (hits > (end - start) * 0.20) return true;
    }
    return false;
  });
}

for (const order of ['报价先到', '报价后到', '过期报价']) {
  test('收盘后涨停看板日 K 和竞价分隔线 · ' + order, async ({ page }) => {
    await page.clock.setFixedTime(new Date(today + 'T15:20:00+08:00'));
    await stubWebSpeech(page);
    await stubNotification(page);
    await setupApiMocks(page);
    const serve = data => route => route.fulfill({ json: { ok: true, source: 'cache', data } });
    await page.route('**/api/cache/calendar/trade-dates**', serve({ dates: ['2026-12-30', today] }));
    await page.route('**/api/cache/limit-up?**', serve({ limitUpItems: [item], brokenItems: [] }));
    await page.route('**/api/cache/kline**', serve({ code, items: daily }));
    await page.route('**/api/cache/intraday**', serve({ code, date: today, items: ['09:30', '15:00'].map(t => ({
      time: Date.parse(today + 'T' + t + ':00Z') / 1000, close: 18.65, preClose: 16.95, volume: 629
    })) }));
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/api/tencent/**', async route => {
      if (order === '报价后到') await pending;
      await route.fulfill({ body: quote(order === '过期报价' ? '20261230150000' : '20261231151857') });
    });
    const received = page.waitForResponse('**/api/tencent/**');
    await page.goto('/#/limit-up');
    const row = page.locator('tr[data-code="sh600850"]');
    if (order !== '报价后到') await received;
    if (order === '报价先到') {
      await expect(row).toContainText('18.63');
      // 另一条自选请求迟到，不能把看板末柱退回昨天。
      await page.evaluate(async code => {
        const { state } = (await import('/src/js/app.js'))._internal();
        state.quotes.set(code, { code, price: 16.95, quoteDate: '20261230', updateTime: '20261230150000' });
      }, code);
    }
    await row.locator('.chart-trigger').click();
    const status = page.locator('#lu-chart-status-sh600850');
    const legend = page.locator('.kline-crosshair-detail .legend-line-main');
    if (order === '报价后到') {
      await expect(status).toContainText('80 根');
      release();
      await received;
    }
    if (order === '过期报价') {
      await expect(status).toContainText('80 根');
      await expect(legend).toContainText('2026-12-30');
      await expect(legend).toContainText('收 16.95');
      return;
    }
    await expect(status).toContainText('81 根');
    await expect(legend).toContainText(/2026-12-31.*开 18.63.*高 18.65.*低 18.21.*收 18.65.*340,503/);
    const intraday = page.locator('#lu-intraday-chart-host-sh600850');
    await expect.poll(() => hasAuctionDivider(intraday)).toBe(true);
    await expect.poll(() => hasVisibleZeroLine(intraday)).toBe(true);
    // 看板列表刷新成功而补取报价失败，保留当日已确认的末柱。
    await page.route('**/api/tencent/**', route => route.fulfill({ status: 503, body: '' }));
    await page.evaluate(async () => {
      const { limitUpCtrl } = await import('/src/js/app.js');
      await limitUpCtrl.fetchListNow();
    });
    // 重新加载仍返回截止昨日的历史序列，末柱既要保留也必须在视口内。
    await page.locator('#lu-chart-reload-sh600850').click();
    await expect(status).toContainText('81 根');
    await expect.poll(() => page.evaluate(async code => {
      const { limitUpChartMgr } = await import('/src/js/app.js');
      const to = limitUpChartMgr.klineCtlMap.get(code).getVisibleRange()?.to;
      return typeof to === 'object' ? [to.year, to.month, to.day].join('-') : to;
    }, code)).toBe(today);
    await page.locator('#lu-chart-host-sh600850').hover({ position: { x: 150, y: 70 } });
    await expect(legend).not.toContainText(today);
    await page.mouse.move(0, 0);
    await expect(legend).toContainText(today);
    await page.locator('#theme-toggle').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => hasAuctionDivider(intraday)).toBe(true);
    await expect.poll(() => hasVisibleZeroLine(intraday)).toBe(true);
  });
}
