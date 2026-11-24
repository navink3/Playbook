import { expect, test } from '@playwright/test';

test('the app starts and the health check answers', async ({ page, request }) => {
  const health = await request.get('/api/health');
  expect(health.ok()).toBe(true);
  // The readiness check also asks the database (review after Wave 9, finding 11).
  const ready = await request.get('/api/health/ready');
  expect(ready.status()).toBe(200);
  expect(await ready.json()).toEqual({ status: 'ok' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'The Hub' })).toBeVisible();
});
