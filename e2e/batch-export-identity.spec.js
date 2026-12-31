import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { clearLocalStorage, setupApiMocks, stubNotification } from './helpers.js';

async function exported(page, id) {
  const download = page.waitForEvent('download');
  await page.locator(id).click();
  return readFile(await (await download).path(), 'utf8');
}

test.beforeEach(async ({ page }) => {
  await clearLocalStorage(page);
  await setupApiMocks(page);
  await stubNotification(page);
  await page.goto('/');
  await expect(page.locator('#code-input')).toBeVisible();
});

test('TXT download and adding it back restores both 000001 exchanges', async ({ page }) => {
  const input = page.locator('#code-input');
  const codes = ['sh000001', 'sz000001', 'sh600000'];
  await input.fill(codes.join(','));
  await input.press('Enter');
  for (const code of codes) await expect(page.locator('tr[data-code="' + code + '"]')).toBeVisible();
  await page.getByRole('button', { name: '批量与导出' }).click();
  const txt = await exported(page, '#btn-export-all-txt');
  await page.getByRole('button', { name: '全选', exact: true }).click();
  await page.getByRole('button', { name: '删除选中', exact: true }).click();
  await page.getByRole('button', { name: '确定删除', exact: true }).click();
  for (const code of codes) await expect(page.locator('tr[data-code="' + code + '"]')).toHaveCount(0);
  await input.fill(txt.trim().split(/\r?\n/).join(','));
  await page.locator('.add-actions button').click();
  for (const code of codes) await expect(page.locator('tr[data-code="' + code + '"]')).toBeVisible();
});

test('CSV downloads actual futures OI; all-existing mixed-case list reports no additions', async ({ page }) => {
  const input = page.locator('#code-input');
  await input.fill('usAAPL,GL_CL0,au2612');
  await input.press('Enter');
  for (const code of ['usAAPL', 'GL_CL0', 'au2612']) await expect(page.locator('tr[data-code="' + code + '"]')).toBeVisible();
  await input.fill('usaapl,gl_cl0');
  await input.press('Enter');
  await expect(page.locator('#status-bar')).toContainText('所输标的已全在监控列表中');
  await page.getByRole('button', { name: '批量与导出' }).click();
  await expect.poll(() => page.evaluate(async () => {
    const { state, monitorCtrl } = (await import('/src/js/app.js'))._internal();
    return !state.loading && !monitorCtrl.inspect().inFlight;
  })).toBe(true);
  await page.evaluate(async () => {
    const { state } = (await import('/src/js/app.js'))._internal();
    const { parseSinaFuture } = await import('/src/js/parser.js');
    const q = parseSinaFuture('var hq_str_nf_AU2612="测试,090000,400,410,399,405,406,407,406,0,405,0,0,3210,654";')[0];
    state.quotes.set(q.code, q);
  });
  const csv = await exported(page, '#btn-export-all');
  expect(csv.split('\r\n').find(row => row.startsWith('AU2612,'))).toMatch(/,654,3210,期货$/);
});
