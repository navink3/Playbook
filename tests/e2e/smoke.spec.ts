import { expect, test } from '@playwright/test';

test('the app starts and the health check answers', async ({ page, request }) => {
  const health = await request.get('/api/health');
  expect(health.ok()).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'The Hub' })).toBeVisible();
});
