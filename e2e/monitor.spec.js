// 监控页基本功能 e2e
import { test, expect } from '@playwright/test';
import { setupApiMocks, clearLocalStorage, stubWebSpeech, stubNotification, DEFAULT_TIMEOUT } from './helpers.js';

test.describe('监控页', () => {
  test.beforeEach(async ({ page }) => {
    await clearLocalStorage(page);
    await stubWebSpeech(page);
    await stubNotification(page);
    await setupApiMocks(page);
  });

  test('输入代码 + 回车 → 表格出现一行', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sh600519"] .name')).toContainText('贵州茅台', { timeout: DEFAULT_TIMEOUT });
  });

  test('多个代码逗号分隔 → 多行', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519,sz000858,sh688981');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="sz000858"]')).toBeVisible();
    await expect(page.locator('tr[data-code="sh688981"]')).toBeVisible();
  });

  test('备源缺价或全源异常不覆盖现价，原位标记并恢复', async ({ page }) => {
    let price = 1080;
    let outage = false;
    await page.unroute('**/api/tencent**');
    await page.unroute('**/api/eastmoney/qt/**');
    await page.route('**/api/tencent**', route => route.fulfill({ status: outage ? 502 : 200, body: '' }));
    await page.route('**/api/eastmoney/qt/**', route => {
      if (outage) return route.fulfill({ status: 502, body: 'synthetic source outage' });
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: { f43: price, f57: '600519', f58: 'fixture', f60: 1000, f107: 1 } })
      });
    });
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    const row = page.locator('tr[data-code="sh600519"]');
    const cell = row.locator('[data-field="price"]');
    await expect(cell).toHaveText('10.80');
    const mounted = await row.elementHandle();
    const refresh = page.getByRole('button', { name: /立即刷新/ });
    await expect(refresh).toHaveCount(1);
    price = '-';
    await refresh.click();
    await expect(row).toHaveAttribute('data-stale', 'true');
    await expect(cell).toHaveText('10.80');
    await expect(cell).toHaveAttribute('title', /未刷新/);
    expect(await row.evaluate((el, original) => el === original, mounted)).toBe(true);
    price = 1090;
    await refresh.click();
    await expect(cell).toHaveText('10.90');
    await expect(row).not.toHaveAttribute('data-stale', 'true');
    outage = true;
    await refresh.click();
    await expect(row).toHaveAttribute('data-stale', 'true');
    await expect(cell).toHaveText('10.90');
    outage = false;
    price = 1100;
    await refresh.click();
    await expect(cell).toHaveText('11.00');
    await expect(row).not.toHaveAttribute('data-stale', 'true');
    expect(await row.evaluate((el, original) => el === original, mounted)).toBe(true);
    await mounted.dispose();
  });

  test('同号沪深行只接受匹配的备源；错市回包只标记指数，恢复后各自刷新', async ({ page }) => {
    let market = 1, indexPrice = 3300;
    const f = Array(40).fill('');
    [f[1], f[2], f[3], f[4]] = ['Bank', '000001', 10, 10];
    await page.route('**/api/tencent**', route =>
      route.fulfill({ body: 'v_sz000001="' + f.join('~') + '";' }));
    await page.route('**/api/eastmoney/qt/**', route => route.fulfill({ json: {
      data: { f57: '000001', f107: market, f58: 'Index', f43: indexPrice * 100, f60: 330000 }
    } }));
    await page.goto('/');
    await page.fill('#code-input', 'sz000001,sh000001');
    await page.press('#code-input', 'Enter');
    const bank = page.locator('tr[data-code="sz000001"]');
    const index = page.locator('tr[data-code="sh000001"]');
    const price = row => row.locator('[data-field="price"]');
    const refresh = page.getByRole('button', { name: /立即刷新/ });
    await expect(price(index)).toHaveText('3300.00');
    await expect(price(bank)).toHaveText('10.00');
    market = 0; indexPrice = 3400;
    await refresh.click();
    await expect(index).toHaveAttribute('data-stale', 'true');
    await expect(price(index)).toHaveText('3300.00');
    await expect(price(bank)).toHaveText('10.00');
    await expect(bank).not.toHaveAttribute('data-stale', 'true');
    market = 1;
    await refresh.click();
    await expect(price(index)).toHaveText('3400.00');
    await expect(index).not.toHaveAttribute('data-stale', 'true');
    await expect(price(bank)).toHaveText('10.00');
  });

  test('删除按钮移除一行', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="sh600519"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await page.click('tr[data-code="sh600519"] .btn-link');
    const confirmBtn = page.locator('.app-modal-confirm-btn');
    await expect(confirmBtn).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await confirmBtn.click();
    await expect(page.locator('tr[data-code="sh600519"]')).toHaveCount(0, { timeout: DEFAULT_TIMEOUT });
  });

  test('主题切换 + localStorage 持久化', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    const initial = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click('#theme-toggle');
    const after = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(after).not.toBe(initial);
    const stored = await page.evaluate(() => localStorage.getItem('app_theme'));
    expect(stored).toBe(after);
  });

  test('刷新频率下拉切换', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.selectOption('#refresh-select', '60000');
    const stored = await page.evaluate(() => localStorage.getItem('app_settings'));
    expect(stored).toContain('60000');
  });

  test('状态栏在添加后更新', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await expect(page.locator('#status-bar')).toContainText('共 0 项');
    await page.fill('#code-input', 'sh600519');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('#status-bar')).toContainText('共 1 项', { timeout: DEFAULT_TIMEOUT });
  });

  test('10日涨幅扫描按钮会 POST 启动任务且不把正常状态显示成错误', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    const requestPromise = page.waitForRequest((request) => (
      request.method() === 'POST' && request.url().includes('/api/cache/momentum/ten-day/scan')
    ));
    await page.getByRole('button', { name: '扫描', exact: true }).click();
    await requestPromise;
    await expect(page.locator('.momentum-actions')).not.toContainText('错误:', { timeout: DEFAULT_TIMEOUT });
  });

  test('部分股票池扫描保留结果并显示覆盖警告', async ({ page }) => {
    await page.route('**/api/cache/momentum/ten-day**', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: {
        status: 'partial', universeComplete: false, universeSize: 33, scanned: 33,
        message: '全市场股票名单不可用，仅扫描本机缓存中的 33 只股票，不能代表全市场结果',
        items: [{ code: 'sh600519', name: '贵州茅台', gainPercent: 48.5, price: 2000 }]
      } })
    }));
    await page.goto('/');
    await page.getByRole('button', { name: '扫描', exact: true }).click();
    await expect(page.locator('.momentum-actions')).toContainText('不能代表全市场结果');
    await expect(page.locator('tr[data-momentum-code="sh600519"]')).toBeVisible();
  });

  test('输入期货代码（如 rb2510）→ 表格出现期货行并显示持仓量', async ({ page }) => {
    await page.goto('http://127.0.0.1:5173/');
    await page.fill('#code-input', 'rb2510');
    await page.press('#code-input', 'Enter');
    await expect(page.locator('tr[data-code="rb2510"]')).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="rb2510"] .name')).toContainText('螺纹钢2510', { timeout: DEFAULT_TIMEOUT });
    await expect(page.locator('tr[data-code="rb2510"]')).toContainText('持仓', { timeout: DEFAULT_TIMEOUT });
  });

  test('10日强势股行点击展开图表并挂载 Canvas (F-P0-1 验证)', async ({ page }) => {
    await page.route('**/api/cache/momentum/ten-day**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          source: 'cache',
          data: {
            status: 'complete',
            date: '20260605',
            threshold: 45,
            lookbackDays: 10,
            universeSize: 1,
            scanned: 1,
            items: [
              {
                code: 'sh600519',
                name: '贵州茅台',
                gainPercent: 48.5,
                maxGainPercent: 52.3,
                pullbackPercent: -3.8,
                price: 2000,
                changePercent: 5.2,
                amount: 8000000000,
                industry: '白酒',
                reason: '消费复苏'
              }
            ]
          }
        })
      });
    });

    await page.goto('http://127.0.0.1:5173/');
    await page.getByRole('button', { name: '扫描', exact: true }).click();
    const row = page.locator('tr[data-momentum-code="sh600519"]');
    await expect(row).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    // 峰值副行：主数值为当前 10 日涨幅，副行显示触及值与回踩幅度（b321522 新 UI）
    await expect(row.locator('.momentum-gain-main')).toContainText('+48.50%', { timeout: DEFAULT_TIMEOUT });
    await expect(row.locator('.momentum-gain-sub')).toContainText('触及 +52.30% · 回踩 -3.80%', { timeout: DEFAULT_TIMEOUT });
    await row.click();
    const chartRow = page.locator('tr.momentum-chart-row[data-chart-for="sh600519"]');
    await expect(chartRow).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    const host = page.locator('#momentum-chart-host-sh600519');
    await expect(host).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    await expect(host.locator('canvas').first()).toBeVisible({ timeout: DEFAULT_TIMEOUT });
  });

  test('峰值达标但已跌回成本线以下的标的保留在列表并显示回踩副行', async ({ page }) => {
    await page.route('**/api/cache/momentum/ten-day**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          source: 'cache',
          data: {
            status: 'complete',
            date: '20260605',
            threshold: 45,
            lookbackDays: 10,
            universeSize: 1,
            scanned: 1,
            items: [
              {
                code: 'sz000001',
                name: '平安银行',
                gainPercent: -1.2,
                maxGainPercent: 52.3,
                pullbackPercent: -53.5,
                price: 11.5,
                changePercent: -2.1,
                amount: 3000000000,
                industry: '银行'
              }
            ]
          }
        })
      });
    });

    await page.goto('http://127.0.0.1:5173/');
    await page.getByRole('button', { name: '扫描', exact: true }).click();
    const row = page.locator('tr[data-momentum-code="sz000001"]');
    await expect(row).toBeVisible({ timeout: DEFAULT_TIMEOUT });
    // 当前涨幅为负也要保留（用户决策：回踩监控要盯的正是这类标的），主数值显示负涨幅
    await expect(row.locator('.momentum-gain-main')).toContainText('-1.20%', { timeout: DEFAULT_TIMEOUT });
    await expect(row.locator('.momentum-gain-sub')).toContainText('触及 +52.30% · 回踩 -53.50%', { timeout: DEFAULT_TIMEOUT });
    await expect(row).toContainText('10日触及+52.30%(回踩-53.50%)', { timeout: DEFAULT_TIMEOUT });
  });
});
