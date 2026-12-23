'use strict';

const { test, expect } = require('@playwright/test');
const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

const scripts = new Map([
  ['jquery-3.5.1.min.js', 'node_modules/jquery/dist/jquery.min.js'],
  ['webflow.js', 'public/js/webflow.js'],
  ['imask-7.6.1.min.js', 'node_modules/imask/dist/imask.min.js'],
]);

async function prepareBlockedStorage(page, baseURL) {
  // Browsers can deny access before getItem or setItem is even called.
  await page.addInitScript(() => {
    const deny = () => { throw new DOMException('Access denied', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { get: deny });
    Object.defineProperty(window, 'sessionStorage', { get: deny });
    Object.defineProperty(document, 'cookie', { get: deny, set: deny });
  });

  const submissions = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === baseURL) {
      return route.continue();
    }
    if (url.href === 'https://example.invalid/lead' && request.method() === 'POST') {
      submissions.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: { ok: true, submission_id: 'test-submission' } });
    }
    const script = scripts.get(url.pathname.split('/').pop());
    if (script && url.href.startsWith(assetsCdnBase + '/js/')) {
      return route.fulfill({ path: script, contentType: 'application/javascript' });
    }
    return route.abort();
  });
  return submissions;
}

for (const [kind, path, root] of [
  ['lead', '/form/', '#tg-send'],
  ['newsletter', '/', '#newsletter-send'],
]) {
  for (const tagged of [false, true]) {
    const scenario = tagged ? 'with URL attribution' : 'without tags';
    test(`${kind} submits once ${scenario} when browser storage is blocked`, async ({ page, baseURL }) => {
      const submissions = await prepareBlockedStorage(page, baseURL);
      const url = tagged ? path + '?utm_source=test&utm_campaign=storage&gclid=click' : path;
      await page.goto(url);
      const form = page.locator(root).locator('form');
      await form.locator('[name="phone"]').fill('9991234567');
      if (kind === 'lead') {
        await form.locator('[name="name"]').fill('Анна');
        await form.getByRole('combobox').click();
        await form.getByRole('option', { name: 'Написать в WhatsApp' }).click();
      }
      await form.locator('[type="submit"]').click();

      await expect(page.locator(root).locator('.success-message')).toBeVisible();
      expect(submissions).toHaveLength(1);
      expect(submissions[0].form_type).toBe(kind);
      const expected = tagged ? { utm_source: 'test', utm_campaign: 'storage', gclid: 'click' } : undefined;
      expect(submissions[0].utm).toEqual(expected);
    });
  }
}
