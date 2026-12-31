// K 线图展开 e2e
import { test, expect } from '@playwright/test';
import { setupApiMocks, clearLocalStorage, stubWebSpeech, stubNotification, DEFAULT_TIMEOUT } from './helpers.js';
import { TENCENT_QUOTES_BODY_1 } from './fixtures/tencent-quotes.js';

function liveQuoteBody({ price, high, low, volume, amount }) {
  const match = TENCENT_QUOTES_BODY_1.match(/="([\s\S]*)";/);
  const fields = match[1].split('~');
  const prevClose = Number(fields[4]);
  fields[1] = 'Moutai';
  fields[3] = String(price);
  fields[5] = '1808.00';
  fields[6] = String(volume);
  fields[30] = '20260611100500'; // same day as this test's controlled market clock
  fields[31] = (price - prevClose).toFixed(2);
  fields[32] = (((price / prevClose) - 1) * 100).toFixed(2);
  fields[33] = String(high);
  fields[34] = String(low);
  fields[35] = `${price}/${volume}/${amount}`;
  return `v_sh600519="${fields.join('~')}";`;
}

test.describe('K 线图展开', () => {
  test.beforeEach(async ({ page }) => {
    await clearLocalStorage(page);
    await stubWebSpeech(page);
    await stubNotification(page);
    await setupApiMocks(page);
  });

  test('监控页点行 → K 线在该行下方展开', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sh600519"] .name')).toContainText('贵州茅台', { timeout: DEFAULT_TIMEOUT });
    // 点行
    await page.locator('tr[data-code="sh600519"] td.code').click();
    // chart-row 出现
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    // chart-host 出现
    await expect(page.locator('#chart-host-sh600519')).toBeVisible();
    // 状态显示已加载
    await expect(page.locator('#chart-status-sh600519')).toContainText(/\d+ 根/, { timeout: DEFAULT_TIMEOUT });
  });

  test('K 线与成交量独立分窗，切换主题和收窄页面后仍有分界', async ({ page }) => {
    await page.goto('/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('#chart-status-sh600519')).toContainText(/\d+ 根/);

    const host = page.locator('#chart-host-sh600519');
    // Lightweight Charts 在两块绘图区之间插入一行横跨坐标轴的分隔单元格。
    const divider = host.locator('td[colspan="3"]');
    await expect(divider).toBeVisible();
    const warmColor = await divider.evaluate(el => getComputedStyle(el).backgroundColor);
    await page.locator('#theme-toggle').click();
    await page.locator('#theme-toggle').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(divider).not.toHaveCSS('background-color', warmColor);
    await expect(divider).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const price = await host.locator('tr').nth(0).boundingBox();
    const line = await divider.boundingBox();
    const volume = await host.locator('tr').nth(2).boundingBox();
    expect(price.height).toBeGreaterThan(volume.height);
    expect(volume.height).toBeGreaterThan(50);
    expect(line.width).toBe(price.width);
    expect(price.y + price.height).toBe(line.y);
    expect(line.y + line.height).toBe(volume.y);
  });

  test('K 线数据加载后 chart-host 不应被清空（回归测试）', async ({ page }) => {
    // 场景：点行 → 图表 ctl 创建 → K线异步加载完成 → renderTable 重建表 → ?
    // bug: renderTable 的 wrap.innerHTML='' 销毁了旧 chart-host，但 chartInstanceMap
    //      里的 ctl 引用还是旧的 detached element。新 host 因 ctl 仍在 map 而被跳过。
    // 修复后：等 K线加载完成时，chart-host 应有 children（chart 实际 DOM）。
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sh600519"] .name')).toContainText('贵州茅台', { timeout: DEFAULT_TIMEOUT });

    // 点行
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });

    // 等 K线数据真的加载完成（status 显示 N 根）
    await expect(page.locator('#chart-status-sh600519')).toContainText(/\d+ 根/, { timeout: DEFAULT_TIMEOUT });

    // 等一小段时间让 renderData 的 finally 跑完
    await page.waitForTimeout(500);

    // 关键断言：chart-host 必须有 children（chart 实际创建了 DOM）
    const hostInfo = await page.evaluate(() => {
      const host = document.getElementById('chart-host-sh600519');
      if (!host) return { error: 'no host' };
      return {
        childrenCount: host.children.length,
        canvasCount: host.querySelectorAll('canvas').length,
        innerHTMLLength: host.innerHTML.length
      };
    });
    console.log('hostInfo after data load:', JSON.stringify(hostInfo));
    // chart-host 必须有 chart 实际的 DOM 节点（不依赖 canvas 在 headless 中是否渲染）
    // 真实浏览器：children > 0, canvas > 0
    // headless：children > 0（可能有 table 元素等），canvas = 0
    expect(hostInfo.childrenCount).toBeGreaterThan(0);
  });

  test('定时刷新不应重建 chart ctl（保留缩放/拖动）', async ({ page }) => {
    // bug: refreshNow finally 调 renderData → renderTable → 销毁所有 chart ctl。
    //      即使 updateChartLastTickMulti 用 series.update 保留缩放，下一步
    //      renderTable 直接销毁重建，缩放丢失。
    // 修复后：refresh 期间 ctl 容器内容应保持稳定（ctl 未重建）。
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sh600519"] .name')).toContainText('贵州茅台', { timeout: DEFAULT_TIMEOUT });

    // 点行展开 K线
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#chart-status-sh600519')).toContainText(/\d+ 根/, { timeout: DEFAULT_TIMEOUT });

    // 等 K线 chart 真正创建（host 有 children）
    await page.waitForFunction(() => {
      const h = document.getElementById('chart-host-sh600519');
      return h && h.children.length > 0;
    }, { timeout: 5000 });

    // 等 kline 异步加载的 renderData 跑完（500ms 后 ctl 才是稳定的初始态）
    await page.waitForTimeout(500);

    // 拿 chart 容器的 outerHTML 标识（chart 根 DIV 是 lightweight-charts 创建的）
    const before = await page.evaluate(() => {
      const h = document.getElementById('chart-host-sh600519');
      if (!h) return null;
      const root = h.firstElementChild;
      // 标记 chart 根 DIV（给一个随机属性便于后续比对）
      if (root && !root.dataset.testMarker) {
        root.dataset.testMarker = 'before-' + Date.now();
      }
      return root ? root.dataset.testMarker : null;
    });
    expect(before).toBeTruthy();

    // 触发一次 refresh（用自然 10s 周期太慢，这里直接调内部 API）
    // 访问 _forceRefresh via window（需要 expose，简化方案：等 status bar 时间戳变化）
    // 简化：把刷新间隔改成 1s 然后等 1.5s
    await page.selectOption('#refresh-select', '3000');
    await page.waitForTimeout(3500);  // 至少一次 refresh

    const after = await page.evaluate(() => {
      const h = document.getElementById('chart-host-sh600519');
      if (!h) return null;
      const root = h.firstElementChild;
      return root ? root.dataset.testMarker : null;
    });

    // chart 根 DIV 应该是同一个（data-testMarker 保留），证明 ctl 未重建
    expect(after).toBe(before);
  });

  test('批量添加只拉报价，操作第二行和全选保留第一行图表', async ({ page }) => {
    const klineLoads = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.pathname === '/api/cache/kline') klineLoads.push(url.searchParams.get('code'));
    });
    await page.goto('/');
    await page.fill('#code-input', 'sh600519,sz000858');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('#watch-tbody tr[data-code="sh600519"] .name')).toContainText('贵州茅台');
    expect(klineLoads).toEqual([]);
    const trigger = page.locator('#watch-tbody .chart-trigger');
    await trigger.first().click();
    await expect(page.locator('#intraday-status-sh600519')).toContainText('点');
    const first = page.locator('tr[data-chart-for="sh600519"]');
    const original = await first.locator('canvas').elementHandles();
    expect(original.length).toBeGreaterThan(0);
    await trigger.nth(1).click();
    await expect(page.locator('#intraday-status-sz000858')).toContainText('点');
    await expect(trigger.nth(1)).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#watch-select-all').check();
    await expect(page.locator('#watch-tbody input[data-code]:checked')).toHaveCount(2);
    await page.locator('tr[data-chart-for="sz000858"] .chart-close').click();
    await expect(trigger.nth(1)).toBeFocused();
    await expect(trigger.nth(1)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('tr[data-chart-for="sz000858"]')).toHaveCount(0);
    await page.locator('tr[data-code="sz000858"] .btn-link').click();
    await page.locator('.app-modal-confirm-btn').click();
    await expect(trigger).toHaveCount(1);
    await page.fill('#code-input', 'sz000858');
    await page.press('#code-input', 'Enter');
    await expect(trigger).toHaveCount(2);
    expect(await first.evaluate((row, canvases) => canvases.every(el => row.contains(el)), original)).toBe(true);
  });

  test('回读其他标签页的自选删除后，再添加同一标的能正常展开', async ({ page }) => {
    await page.goto('/');
    const add = async codes => {
      await page.fill('#code-input', codes);
      await page.press('#code-input', 'Enter');
    };
    await add('sh600519,sz000858');
    const trigger = page.locator('tr[data-code="sh600519"] .chart-trigger');
    await trigger.click();
    await expect(page.locator('#chart-status-sh600519')).toContainText('根');
    await page.evaluate(() => localStorage.setItem('stock_watch_list', JSON.stringify(['sz000858'])));
    await add('sh688981');
    await expect(trigger).toHaveCount(0);
    await add('sh600519');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(page.locator('#chart-status-sh600519')).toContainText('根');
    await expect(page.locator('#chart-host-sh600519 canvas:visible').first()).toBeVisible();
    await expect(page.locator('#intraday-chart-host-sh600519 canvas:visible').first()).toBeVisible();
  });

  test('强势股图表在开关其他图表时保留原有画布', async ({ page }) => {
    await page.route('**/api/cache/momentum/ten-day**', route => route.fulfill({ json: {
      ok: true, data: { status: 'complete', date: '20260605', items: [
        { code: 'sh600519', name: '甲', gainPercent: 55, maxGainPercent: 55, price: 90 },
        { code: 'sz000858', name: '乙', gainPercent: 51, maxGainPercent: 51, price: 70 }
      ] }
    } }));
    await page.goto('/');
    await page.locator('#momentum-scan').click();
    await page.locator('[data-momentum-code="sh600519"] .chart-trigger').click();
    await expect(page.locator('#momentum-chart-status-sh600519')).toContainText('根');
    const canvas = await page.locator('#momentum-chart-host-sh600519 canvas').first().elementHandle();
    await page.locator('[data-momentum-code="sz000858"] .chart-trigger').click();
    await expect(page.locator('#momentum-chart-status-sz000858')).toContainText('根');
    await page.locator('[data-chart-for="sz000858"] .btn-close-chart').click();
    await expect(page.locator('#momentum-chart-host-sz000858')).toHaveCount(0);
    expect(await canvas.evaluate(node => node.isConnected)).toBe(true);
  });

  test('监控页展开 2 只股票 → 2 个 K 线图同时存在', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519,sz000858');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sz000858"]')).toBeVisible();
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await page.locator('tr[data-code="sz000858"] td.code').click();
    await expect(page.locator('#chart-host-sh600519')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#chart-host-sz000858')).toBeVisible();
    // 2 个独立的 chart-row
    await expect(page.locator('tr.chart-row[data-chart-for]')).toHaveCount(2);
  });

  test('监控页展开后显示左分时 + 右K线', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('#intraday-chart-host-sh600519')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#chart-host-sh600519')).toBeVisible();
    await expect(page.locator('#intraday-status-sh600519')).toContainText(/分时|点/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#intraday-status-sh600519')).toContainText(/%/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#intraday-status-sh600519')).toContainText(/AKTools/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#chart-status-sh600519')).toContainText(/\d+ 根/, { timeout: DEFAULT_TIMEOUT });
  });

  test('交易时段连续报价同步更新表格和左侧分时末点', async ({ page }) => {
    await page.route('**/api/cache/calendar/trade-dates**', route => route.fulfill({
      json: { ok: true, data: { dates: ['2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10', '2026-06-11'] } }
    }));
    await page.addInitScript(() => {
      const RealDate = Date;
      const realStart = RealDate.now();
      const marketStart = RealDate.parse('2026-06-11T02:05:10.000Z');
      class MarketDate extends RealDate {
        constructor(...args) {
          super(...(args.length ? args : [marketStart + (RealDate.now() - realStart)]));
        }
        static now() { return marketStart + (RealDate.now() - realStart); }
      }
      globalThis.Date = MarketDate;
    });
    await page.unroute('**/api/tencent**');
    let quoteCalls = 0;
    await page.route('**/api/tencent**', async (route) => {
      quoteCalls += 1;
      const body = quoteCalls === 1
        ? liveQuoteBody({ price: 1850, high: 1860, low: 1800, volume: 12500, amount: 2310000000 })
        : liveQuoteBody({ price: 1852, high: 1862, low: 1799, volume: 13000, amount: 2407600000 });
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body });
    });

    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('#intraday-status-sh600519')).toContainText(/点/, { timeout: DEFAULT_TIMEOUT });
    await page.click('button:has-text("立即刷新")');
    await expect.poll(() => quoteCalls, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
    await expect(page.locator('tr[data-code="sh600519"] td').nth(4)).toHaveText('1852.00');
    await expect(page.locator('#intraday-status-sh600519')).toContainText('1852.00');
  });

  test('监控页多图周期互不影响', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519,sz000858');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sz000858"]')).toBeVisible();
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await page.locator('tr[data-code="sz000858"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1d"]')).toHaveClass(/active/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr.chart-row[data-chart-for="sz000858"] .period-tab[data-period="1d"]')).toHaveClass(/active/);
    await page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1m"]').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1m"]')).toHaveClass(/active/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr.chart-row[data-chart-for="sz000858"] .period-tab[data-period="1d"]')).toHaveClass(/active/);
  });

  test('监控页关闭按钮 → K 线消失', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.click('tr.chart-row[data-chart-for="sh600519"] .chart-close');
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toHaveCount(0, { timeout: DEFAULT_TIMEOUT });
  });

  test('K 线周期 tab 切换', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    // 默认日 K 应该是 active
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1d"]')).toHaveClass(/active/);
    // 点 1m tab
    await page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1m"]').click();
    await expect(page.locator('tr.chart-row[data-chart-for="sh600519"] .period-tab[data-period="1m"]')).toHaveClass(/active/, { timeout: DEFAULT_TIMEOUT });
  });

  test('涨停看板点行 → 行内 K 线展开 + 周期 tab', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/#/limit-up');
    await expect(page.locator('#lu-groups')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.lu-code').click();
    await expect(page.locator('tr[data-chart-for="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    // 8 个周期 tab
    await expect(page.locator('tr[data-chart-for="sh600519"] .lu-period-tab')).toHaveCount(8);
    // 状态显示已加载
    await expect(page.locator('tr[data-chart-for="sh600519"] #lu-chart-status-sh600519')).toContainText(/\d+ 根/, { timeout: DEFAULT_TIMEOUT });
  });

  test('涨停页多图周期互不影响', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/#/limit-up');
    await expect(page.locator('#lu-groups')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="sh600519"] td.lu-code').click();
    await page.locator('tr[data-code="sz000858"] td.lu-code').click();
    await expect(page.locator('tr[data-chart-for="sh600519"] .lu-period-tab[data-period="1d"]')).toHaveClass(/active/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-chart-for="sz000858"] .lu-period-tab[data-period="1d"]')).toHaveClass(/active/);
    await page.locator('tr[data-chart-for="sh600519"] .lu-period-tab[data-period="1m"]').click();
    await expect(page.locator('tr[data-chart-for="sh600519"] .lu-period-tab[data-period="1m"]')).toHaveClass(/active/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-chart-for="sz000858"] .lu-period-tab[data-period="1d"]')).toHaveClass(/active/);
    await expect(page.locator('#lu-intraday-chart-host-sh600519')).toBeVisible();
    await expect(page.locator('#lu-intraday-status-sh600519')).toContainText(/%/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#lu-intraday-status-sh600519')).toContainText(/AKTools/, { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#lu-chart-host-sh600519')).toBeVisible();
  });

  test('监控页期货行点击 → 双图展开（左分时 + 右K线）', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'rb2510');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="rb2510"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.locator('tr[data-code="rb2510"] td.code').click();
    await expect(page.locator('tr.chart-row[data-chart-for="rb2510"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('#chart-host-rb2510')).toBeVisible();
    await expect(page.locator('#intraday-chart-host-rb2510')).toBeVisible();
  });
});


test('监控行展开港股历史半日：午前最后 30 分钟也进入画布，不把空位算成交量', async ({ page }) => {
  await clearLocalStorage(page);
  await setupApiMocks(page);
  await page.clock.setFixedTime(new Date('2026-12-25T08:00:00+08:00'));
  const date = '2026-12-24';
  const code = 'hk00700';
  const midnight = Date.parse(date + 'T00:00:00Z') / 1000;
  const items = Array.from({ length: 151 }, (_, n) => ({
    time: midnight + (570 + n) * 60, close: 100 + n / 100, preClose: 100, volume: 1 + n
  })).filter((_, i) => i !== 20);
  await page.route('**/api/cache/calendar/trade-dates**', route => route.fulfill({
    json: { ok: true, data: { dates: [date] } }
  }));
  await page.route('**/api/tencent**', route => {
    const f = Array(52).fill('');
    [f[1], f[2], f[3], f[4], f[5], f[6], f[30]] = ['fixture', '00700', 100, 100, 100, 33, '20261224120000'];
    return route.fulfill({ body: 'v_r_hk00700="' + f.join('~') + '";' });
  });
  await page.route('**/api/cache/kline**', route => route.fulfill({ json: { ok: true, data: {
    code, name: 'fixture', items: [{ time: date, open: 100, high: 102, low: 99, close: 101, volume: 100 }]
  } } }));
  await page.route('**/api/cache/intraday**', route => {
    const requested = new URL(route.request().url()).searchParams.get('date');
    return route.fulfill({ json: { ok: true, data: { code, date: requested, items: requested === date ? items : [] } } });
  });
  await page.goto('/');
  await page.fill('#code-input', code);
  await page.press('#code-input', 'Enter');
  const row = page.locator('tr[data-code="hk00700"]');
  await expect(row.locator('[data-field="price"]')).toHaveText('100.00');
  await expect.poll(() => page.evaluate(async () => (await import('/src/js/app.js'))._internal().state.tradingDates)).toContain(date);
  await row.locator('td.code').click();
  await expect(page.locator('#intraday-status-hk00700')).toContainText('150 点');
  await expect(page.locator('#intraday-chart-host-hk00700 canvas').first()).toBeVisible();
  const represented = await page.evaluate(async () => {
    const ctl = (await import('/src/js/app.js')).monitorChartMgr.intradayCtlMap.get('hk00700');
    return { slots: ctl._getDisplayTimes().length,
      bars: ctl._getDisplayVolumeData().filter(p => Number.isFinite(p.value)).map(p => [p.time, p.value]) };
  });
  expect(represented).toEqual({ slots: 151, bars: items.map(p => [p.time, p.volume]) });
});


test('部分报价失联时分时仍重取、真实数据不被旧价覆盖，恢复后继续更新', async ({ page }) => {
  await clearLocalStorage(page);
  await stubWebSpeech(page);
  await stubNotification(page);
  await setupApiMocks(page);
  const date = '2026-12-21';
  const a = 'sh600519', b = 'sz000858';
  const at = m => new Date(date + 'T' + m + ':00+08:00');
  const minute = m => Date.parse(date + 'T' + m + ':00Z') / 1000;
  let oldA = false, priceA = 99, priceB = 51, validA = [['10:00', 100]], quoteStamp = '20261221095900';
  const reads = [];
  await page.clock.setFixedTime(at('09:59'));
  await page.route('**/api/cache/calendar/trade-dates**', route => route.fulfill({
    json: { ok: true, data: { dates: [date] } }
  }));
  await page.route('**/api/tencent**', route => {
    const body = [];
    for (const [code, price] of [[a, priceA], [b, priceB]]) {
      if (code === a && oldA) continue;
      if (!route.request().url().includes(code)) continue;
      const f = Array(52).fill('');
      [f[1], f[2], f[3], f[4], f[5], f[6], f[30]] =
        ['fixture', code.slice(2), price, 100, 100, 50, quoteStamp];
      body.push('v_' + code + '="' + f.join('~') + '";');
    }
    return route.fulfill({ body: body.join('\n') });
  });
  await page.route('**/api/eastmoney/qt/**', route => route.fulfill({ status: 502 }));
  await page.route('**/api/cache/kline**', route => {
    const code = new URL(route.request().url()).searchParams.get('code');
    return route.fulfill({ json: { ok: true, data: {
      code, name: 'fixture', items: [{ time: date, open: 100, high: 102, low: 99, close: 101, volume: 100 }]
    } } });
  });
  await page.route('**/api/cache/intraday**', route => {
    const url = new URL(route.request().url());
    const code = url.searchParams.get('code');
    reads.push(code);
    const bars = (code === a ? validA : [['10:00', 51]])
      .map(([m, close]) => ({ time: minute(m), open: close, high: close, low: close, close, preClose: 100, volume: 10 }));
    return route.fulfill({ json: { ok: true, data: { code, date, items: bars } } });
  });
  await page.goto('/');
  await page.fill('#code-input', a + ',' + b);
  await page.press('#code-input', 'Enter');
  const rowA = page.locator('tr[data-code="' + a + '"]');
  const rowB = page.locator('tr[data-code="' + b + '"]');
  await expect(rowA.locator('[data-field="price"]')).toHaveText('99.00');
  await expect(rowB.locator('[data-field="price"]')).toHaveText('51.00');
  await page.evaluate(async () => {
    const app = (await import('/src/js/app.js'))._internal();
    app.state.autoRefreshEnabled = false;
    app.monitorCtrl.stopTimer();
  });
  const refresh = page.getByRole('button', { name: /立即刷新/ });
  await page.clock.setFixedTime(at('10:01'));
  oldA = true; priceB = 52; quoteStamp = '20261221100100';
  await refresh.click();
  await expect(rowA).toHaveAttribute('data-stale', 'true');
  await expect(rowB.locator('[data-field="price"]')).toHaveText('52.00');
  await rowA.locator('td.code').click();
  await rowB.locator('td.code').click();
  await expect(page.locator('#intraday-status-' + a)).toContainText('点');
  await expect(page.locator('#intraday-status-' + b)).toContainText('点');
  const observed = code => page.evaluate(async code => {
    const { monitorChartMgr } = await import('/src/js/app.js');
    return monitorChartMgr.getInst(code).intradayData.items.map(p => [p.time, p.close]);
  }, code);
  expect(await observed(a)).toEqual([[minute('10:00'), 100]]);
  await page.clock.setFixedTime(at('10:02'));
  validA = [['10:00', 100], ['10:01', 102]];
  priceB = 53; quoteStamp = '20261221100200';
  const before = reads.filter(code => code === a).length;
  await refresh.click();
  await expect.poll(() => reads.filter(code => code === a).length).toBeGreaterThan(before);
  await expect.poll(() => observed(a)).toEqual([[minute('10:00'), 100], [minute('10:01'), 102]]);
  await expect.poll(async () => (await observed(b)).at(-1)).toEqual([minute('10:02'), 53]);
  oldA = false; priceA = 101; quoteStamp = '20261221100300';
  await page.clock.setFixedTime(at('10:03'));
  await refresh.click();
  await expect(rowA.locator('[data-field="price"]')).toHaveText('101.00');
  await expect(rowA).not.toHaveAttribute('data-stale', 'true');
  await expect.poll(() => observed(a)).toEqual([[minute('10:00'), 100], [minute('10:01'), 102], [minute('10:03'), 101]]);
});
