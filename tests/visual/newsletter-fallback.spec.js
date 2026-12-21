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
    await expect(page.locator('.equipment .w-slider')).toHaveAttribute('role', 'region');
    await expect(page.locator('main > .divider:has(+ .activity)')).toBeVisible();
    const form = page.locator('#wf-form-Form');
    const submit = form.locator('[type="submit"]');
    await submit.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await expect(page.locator('.activity-block')).toHaveCSS('opacity', '1');

    const phone = form.locator('[name="phone"]');
    await phone.click({ timeout: 5000 });
    await expect(phone).toBeFocused();
    const [policy] = await Promise.all([
      page.waitForEvent('popup'),
      form.locator('a[href="/privacy/"]').click({ timeout: 5000 }),
    ]);
    await expect(policy).toHaveURL(new URL('/privacy/', baseURL).href);
    await policy.close();
    await phone.fill('9991234567');
    await expect(phone).toHaveValue('+7 (999) 123-45-67');
    await submit.click({ timeout: 5000 });
    await expect(page.locator('#newsletter-send .success-message')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0].form_type).toBe('newsletter');
  });
}
