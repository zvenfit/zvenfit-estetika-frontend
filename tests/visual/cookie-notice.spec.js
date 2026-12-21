'use strict';

const { readFile } = require('node:fs/promises');
const { join, basename } = require('node:path');
const { test, expect } = require('@playwright/test');
const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

const key = 'zvenfit_cookie_notice_v1';
const notice = page => page.locator('[data-cookie-consent]');
const dismiss = page => notice(page).getByRole('button', { name: 'Понятно', exact: true });
const stylesheets = new Map();
const scripts = new Map([
  ['jquery-3.5.1.min.js', 'node_modules/jquery/dist/jquery.min.js'],
  ['webflow.js', 'public/js/webflow.js'],
  ['imask-7.6.1.min.js', 'node_modules/imask/dist/imask.min.js'],
]);

// Offline runs can point ZVENFIT_CDN_CSS_DIR at copies of the two published stylesheets.
async function stylesheet(route, url) {
  const folder = process.env.ZVENFIT_CDN_CSS_DIR;
  if (folder) {
    return readFile(join(folder, basename(url.pathname)));
  }
  const response = await route.fetch({ maxRedirects: 0 });
  expect(response.ok(), url.href).toBe(true);
  expect(response.headers()['content-type']).toMatch(/^text\/css/);
  return response.body();
}

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(baseURL).origin) {
      return route.continue();
    }
    if (url.href.startsWith(assetsCdnBase + '/css/') && url.pathname.endsWith('.css')) {
      if (!stylesheets.has(url.href)) {
        stylesheets.set(url.href, stylesheet(route, url));
      }
      return route.fulfill({ contentType: 'text/css', body: await stylesheets.get(url.href) });
    }
    const path = scripts.get(basename(url.pathname));
    if (path && url.href.startsWith(assetsCdnBase + '/js/')) {
      return route.fulfill({ path, contentType: 'application/javascript' });
    }
    return route.abort();
  });
});

for (const path of ['/', '/form/']) {
  test(path + ' dismissal only remembers the notice and keeps tracking intact', async ({ page }) => {
    await page.goto(path + '?utm_source=test');
    await expect(notice(page)).toBeVisible();
    await expect(notice(page).getByRole('button')).toHaveCount(1);
    const placeholder = notice(page).getByRole('link', { name: 'cookie и похожие технологии' });
    await expect(placeholder).toHaveAttribute('aria-disabled', 'true');
    expect(await placeholder.getAttribute('href')).toBeNull();

    const state = () => page.evaluate(() => ({
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookies: document.cookie,
      gtm: window.dataLayer.map(item => item.event),
      metrika: window.ym.a.map(args => args[1]),
    }));
    const before = await state();
    expect(before.gtm).toContain('gtm.js');
    expect(before.metrika).toEqual(['init']);
    expect(before.local.zvenfit_attribution).toContain('utm_source');
    expect(before.local[key]).toBeUndefined();

    await dismiss(page).press('Enter');
    await expect(notice(page)).toBeHidden();
    expect(await state()).toEqual({ ...before, local: { ...before.local, [key]: '1' } });
    await page.reload();
    await expect(notice(page)).toBeHidden();
    await page.goto(path === '/' ? '/form/' : '/');
    await expect(notice(page)).toBeHidden();
  });
}

test('dismissal keeps the 50% scroll threshold stable', async ({ page }) => {
  await page.goto('/');
  const depth = () => page.evaluate(() => window.dataLayer.filter(item => item.event === 'scroll_depth').length);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const scrollTo = y => page.evaluate(async top => {
    window.scrollTo({ top, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, y);
  const middle = Math.ceil(height / 2) - page.viewportSize().height;
  await scrollTo(middle - 8);
  expect(await depth()).toBe(0);
  await dismiss(page).click();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(height);
  await scrollTo(middle - 9);
  expect(await depth()).toBe(0);
  await scrollTo(middle);
  expect(await depth()).toBe(1);
});

test('the open notice leaves footer links reachable without permanent padding', async ({ page }) => {
  await page.goto('/#contact');
  await expect(notice(page)).toBeVisible();
  await expect(page.locator('body')).not.toHaveCSS('padding-bottom', '0px');
  await page.locator('footer a').last().click({ trial: true });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(page.locator('body')).toHaveCSS('padding-bottom', '0px');
});

async function isUncovered(option) {
  return option.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
}

for (const [width, height] of [[375, 667], [990, 710], [844, 390]]) {
  test('contact options stay accessible with the notice at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/form/');
    await expect(notice(page)).toBeVisible();
    const combo = page.getByRole('combobox');
    const options = page.getByRole('option');
    for (const mode of ['Enter', 'Space', 'click', 'ArrowDown']) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.locator('[name="name"]').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(combo).toBeFocused();
      if (mode === 'click') {
        await combo.click();
      } else {
        await page.keyboard.press(mode);
      }
      await expect(options).toHaveCount(4);
      for (const [index, option] of (await options.all()).entries()) {
        if (index) {
          await page.keyboard.press('ArrowDown');
        }
        await expect(option).toHaveClass(/active/);
        await expect.poll(() => isUncovered(option), { message: mode + ' option ' + index }).toBe(true);
      }
      await page.keyboard.press('Escape');
    }
    await combo.click();
    await options.first().click();
    await expect(combo).toHaveText('Позвонить');
  });
}

test('mobile booking button sits above the open notice', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 3));
  const booking = page.locator('.mobile-booking-cta.is-visible');
  await expect(booking).toBeVisible();
  await expect(notice(page)).toBeVisible();
  await expect.poll(async () => {
    const box = await booking.boundingBox();
    return box.y + box.height;
  }).toBeLessThanOrEqual((await notice(page).boundingBox()).y);
  await booking.click();
  await expect(page).toHaveURL(/\/form\/$/);
});

async function submitForm(page, form) {
  const submissions = [];
  await page.route('https://example.invalid/lead', route => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { ok: true, submission_id: 'synthetic' } });
  });
  if (form === 'lead') {
    await page.locator('[name="name"]').fill('Анна');
    await page.getByRole('combobox').press('ArrowDown');
    await page.keyboard.press('Enter');
  }
  await page.locator('[name="phone"]').fill('9991234567');
  const submit = page.locator('form [type="submit"]');
  await submit.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await submit.click();
  await expect(page.locator('.success-message')).toBeVisible();
  expect(submissions).toHaveLength(1);
  expect(submissions[0].utm).toEqual({ utm_source: 'test', utm_medium: 'cpc' });
  expect(await page.evaluate(() => window.dataLayer.filter(item => item.form_type))).toEqual([
    { event: 'form_submit_attempt', form_type: form },
    { event: 'form_submitted', form_type: form },
  ]);
}

for (const form of ['lead', 'newsletter']) {
  const lead = form === 'lead';
  for (const closed of [false, true]) {
    test(form + ' keeps UTM and events with the notice ' + (closed ? 'closed' : 'open'), async ({ page }) => {
      await page.goto((lead ? '/' : '/form/') + '?utm_source=test&utm_medium=cpc');
      if (closed) {
        await dismiss(page).click();
      }
      await page.goto(lead ? '/form/' : '/');
      await expect(notice(page)).toBeVisible({ visible: !closed });
      await submitForm(page, form);
    });
  }

  test(form + ' keeps attribution when the notice cannot read or save dismissal', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(noticeKey => {
      window.blockedNoticeCalls = [];
      for (const method of ['getItem', 'setItem']) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (name, ...args) {
          if (this === localStorage && name === noticeKey) {
            window.blockedNoticeCalls.push(method);
            throw new DOMException('Blocked', 'SecurityError');
          }
          return original.call(this, name, ...args);
        };
      }
    }, key);
    await page.goto((lead ? '/' : '/form/') + '?utm_source=test&utm_medium=cpc');
    await dismiss(page).click();
    await expect(notice(page)).toBeHidden();
    expect(await page.evaluate(() => window.blockedNoticeCalls)).toEqual(['getItem', 'setItem']);
    await page.goto(lead ? '/form/' : '/');
    await expect(notice(page)).toBeVisible();
    await submitForm(page, form);
    expect(errors).toEqual([]);
  });
}
