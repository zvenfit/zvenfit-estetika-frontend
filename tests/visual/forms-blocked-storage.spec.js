'use strict';

const { test, expect } = require('@playwright/test');
const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

const scripts = new Map([
  ['jquery-3.5.1.min.js', 'node_modules/jquery/dist/jquery.min.js'],
  ['webflow.js', 'public/js/webflow.js'],
  ['imask-7.6.1.min.js', 'node_modules/imask/dist/imask.min.js'],
]);

async function prepareBlockedStorage(page, baseURL, allowCookie = false) {
  // Browsers can deny access before getItem or setItem is even called.
  await page.addInitScript(allowCookie => {
    const deny = () => { throw new DOMException('Access denied', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { get: deny });
    Object.defineProperty(window, 'sessionStorage', { get: deny });
    if (!allowCookie) {
      Object.defineProperty(document, 'cookie', { get: deny, set: deny });
    }
  }, allowCookie);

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

async function fillLead(form) {
  await form.locator('[name="name"]').fill('Анна');
  await form.getByRole('combobox').click();
  await form.getByRole('option', { name: 'Написать в WhatsApp' }).click();
}

for (const allowCookie of [false, true]) {
  test(`home to booking keeps attribution via ${allowCookie ? 'cookie' : 'URL'}`, async ({ page, baseURL }) => {
    const submissions = await prepareBlockedStorage(page, baseURL, allowCookie);
    const tags = {
      utm_source: 'test', utm_medium: 'cpc', utm_campaign: 'лето + осень',
      utm_content: 'A/B', utm_term: 'уход & лицо', yclid: 'y', gclid: 'g', fbclid: 'f',
    };
    await page.goto('/?' + new URLSearchParams({ ...tags, other: 'ignored' }));
    const urls = await page.evaluate(() => Array.from(document.links)
      .filter(link => link.pathname === '/form/' && link.origin === location.origin)
      .map(link => link.href));
    expect(urls.length).toBeGreaterThan(0);
    for (const href of urls) {
      expect(Object.fromEntries(new URL(href).searchParams)).toEqual(allowCookie ? {} : tags);
    }

    await page.locator('.home-hero a.button').click();
    await page.waitForURL(url => url.pathname === '/form/');
    const form = page.locator('#tg-send form');
    await form.locator('[name="phone"]').fill('9991234567');
    await fillLead(form);
    await form.locator('[type="submit"]').click();
    await expect(page.locator('#tg-send .success-message')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ form_type: 'lead', utm: tags });
  });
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
        await fillLead(form);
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
