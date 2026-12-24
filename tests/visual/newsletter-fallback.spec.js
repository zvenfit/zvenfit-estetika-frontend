'use strict';

const { test, expect } = require('@playwright/test');

const scripts = new Map([
  ['jquery-3.5.1.min.js', 'node_modules/jquery/dist/jquery.min.js'],
  ['webflow.js', 'public/js/webflow.js'],
  ['imask-7.6.1.min.js', 'node_modules/imask/dist/imask.min.js'],
]);

for (const width of [992, 1440, 1920]) {
  test(`newsletter stays clickable without CDN styles at ${width}px`, async ({ page, context, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome');
    await page.setViewportSize({ width, height: 900 });
    const submissions = [];
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === baseURL) {
        return route.continue();
      }
      if (url.href === 'https://example.invalid/lead' && request.method() === 'POST') {
        submissions.push(request.postDataJSON());
        return route.fulfill({ status: 202, json: { ok: true, submission_id: 'test-newsletter' } });
      }
      const path = scripts.get(url.pathname.split('/').pop());
      if (path && request.resourceType() === 'script') {
        return route.fulfill({ path, contentType: 'application/javascript' });
      }
      // Keep the real slider, but simulate failed CDN styles, fonts and images.
      return route.abort();
    });

    await page.goto('/');
    const equipment = page.getByTestId('equipment-desktop');
    await expect(equipment.getByRole('region', { name: 'carousel' })).toBeVisible();
    await expect(page.getByTestId('equipment-newsletter-divider')).toBeVisible();
    const newsletter = page.getByTestId('newsletter');
    const submit = newsletter.getByRole('button', { name: 'Подписаться на рассылку' });
    await submit.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await expect(newsletter).toHaveCSS('opacity', '1');

    const phone = newsletter.getByLabel('Номер телефона');
    await phone.click({ timeout: 5000 });
    await expect(phone).toBeFocused();
    const [policy] = await Promise.all([
      page.waitForEvent('popup'),
      newsletter.getByRole('link', { name: 'Политикой конфиденциальности' }).click({ timeout: 5000 }),
    ]);
    await expect(policy).toHaveURL(new URL('/privacy/', baseURL).href);
    await policy.close();
    await phone.fill('9991234567');
    await expect(phone).toHaveValue('+7 (999) 123-45-67');
    await submit.click({ timeout: 5000 });
    const success = newsletter.getByTestId('form-success');
    await expect(success).toBeVisible();
    await expect(success).toContainText('Запрос принят');
    await expect(success).toBeInViewport({ ratio: 1 });
    expect(submissions).toHaveLength(1);
    expect(submissions[0].form_type).toBe('newsletter');
  });
}
