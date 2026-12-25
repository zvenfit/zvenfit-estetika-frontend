'use strict';

const { readFile } = require('node:fs/promises');
const { join, basename } = require('node:path');
const { test, expect } = require('@playwright/test');
const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

const key = 'zvenfit_cookie_notice_v1';
const notice = page => page.getByTestId('cookie-notice');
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
    await expect(notice(page)).toHaveCount(1);
    await expect(notice(page).getByRole('button')).toHaveCount(1);
    await expect(dismiss(page)).toBeEnabled();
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
  if (page.viewportSize().width <= 991) {
    await expect(page.getByTestId('page-body')).not.toHaveCSS('padding-bottom', '0px');
  }
  await page.getByRole('contentinfo').getByRole('link', { name: 'Положение об обработке персональных данных' }).click({ trial: true });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(page.getByTestId('page-body')).toHaveCSS('padding-bottom', '0px');
});

async function expectDocumentLinksClear(page) {
  const box = await notice(page).boundingBox();
  for (const [name, href] of [
    ['Политика защиты и обработки персональных данных', '/privacy/'],
    ['Положение об обработке персональных данных', '/personal-data-processing/'],
  ]) {
    const link = page.getByRole('contentinfo').getByRole('link', { name });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toBeInViewport({ ratio: 1 });
    // Measure the text itself, including wrapped lines. A trial click can scroll the page.
    const covered = await link.evaluate((element, banner) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return [...text.getClientRects()].some(rect =>
        rect.right > banner.x && rect.left < banner.x + banner.width &&
        rect.bottom > banner.y && rect.top < banner.y + banner.height);
    }, box);
    expect.soft(covered, href).toBe(false);
  }
}

async function expectContactsClear(page) {
  const header = await page.getByTestId('site-header').boundingBox();
  const heading = await page.getByRole('contentinfo').getByRole('heading').boundingBox();
  expect(heading.y).toBeGreaterThanOrEqual(header.y + header.height);
  await expectDocumentLinksClear(page);
}

test('first Contacts click leaves both document links clear at 1024×768', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  await expect(notice(page)).toBeVisible();
  await page.getByRole('link', { name: 'Контакты' }).click();
  await expect(page.getByTestId('footer-block')).toHaveCSS('opacity', '1');
  expect((await notice(page).boundingBox()).width).toBeLessThanOrEqual(400);
  await expectContactsClear(page);
  await expect(page.getByTestId('page-body')).toHaveCSS('padding-bottom', '0px');
});

for (const [width, height, motion = 'no-preference'] of [
  [360, 780], [360, 800], [375, 812], [390, 844], [412, 839], [480, 854],
  [390, 844, 'reduce'], [480, 854, 'reduce'],
]) {
  test(`first mobile Contacts tap clears both links at ${width}×${height} (${motion})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: motion });
    // Lazy logos above the footer acquire their intrinsic sizes during the first scroll.
    await page.route('**/images/partners/*.webp', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="100"/>',
    }));
    await page.goto('/');
    await expect(notice(page)).toBeVisible();
    await page.getByRole('button', { name: 'Меню' }).tap();
    await page.getByRole('link', { name: 'Контакты' }).tap();
    await expect(page.getByRole('contentinfo')).toBeInViewport();
    await expect(page.getByTestId('footer-block')).toHaveCSS('opacity', '1');
    await page.getByTestId('partners').evaluate(block => Promise.all(Array.from(document.images)
      .filter(img => block.contains(img)).map(img => img.decode())));
    await expectContactsClear(page);
  });
}

test('opening a shared Contacts link clears the header and notice', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chrome');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#contact');
  await expect(notice(page)).toBeVisible();
  await expect(page.getByTestId('footer-block')).toHaveCSS('opacity', '1');
  await expectContactsClear(page);
});

for (const path of ['/', '/form/']) {
  test(path + ' mobile contact icons fit one row at 360px', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(path);
    const icons = page.getByTestId('footer-socials').getByRole('link');
    const boxes = await icons.evaluateAll(links => links.map(link => link.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(6);
    for (const box of boxes) {
      expect(box.top).toBeCloseTo(boxes[0].top, 0);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.right).toBeLessThanOrEqual(360);
    }
  });

  test(path + ' dismissal immediately releases the bottom inset', async ({ page }, testInfo) => {
    if (testInfo.project.name === 'desktop-chrome') {
      await page.setViewportSize({ width: 1024, height: 768 });
    }
    await page.goto(path);
    await expect(notice(page)).toBeVisible();
    const body = page.getByTestId('page-body');
    const scrollToBottom = () => page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await scrollToBottom();
    await expect(page.getByTestId('footer-block')).toHaveCSS('opacity', '1');
    const narrow = page.viewportSize().width <= 991;
    if (narrow) {
      await expect(body).not.toHaveCSS('padding-bottom', '0px');
    }
    // The footer observer can change the scroll limit after it enters the viewport.
    await scrollToBottom();
    await expectDocumentLinksClear(page);
    const before = await page.evaluate(() => ({
      y: scrollY,
      inset: parseFloat(getComputedStyle(document.body).paddingBottom),
    }));
    await dismiss(page).click();
    await expect(notice(page)).toBeHidden();
    // No extra scroll gesture. Only the space occupied by the notice may disappear.
    const after = await page.evaluate(() => ({
      y: scrollY,
      inset: parseFloat(getComputedStyle(document.body).paddingBottom),
      bottom: document.documentElement.scrollHeight - innerHeight,
    }));
    expect(after.inset).toBe(0);
    expect(Math.abs(after.y - after.bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(before.y - after.y - before.inset)).toBeLessThanOrEqual(1);
  });
}

async function isUncovered(option) {
  return option.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
}

// Desktop and tablet share a mouse profile. Overriding the viewport makes those runs identical.
for (const [width, height] of [[320, 568], [360, 640], [375, 667], [990, 710], [844, 390]]) {
  test('contact options stay accessible with the notice at ' + width + 'px', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'tablet-chrome');
    await page.setViewportSize({ width, height });
    await page.goto('/form/');
    await expect(notice(page)).toBeVisible();
    const combo = page.getByRole('combobox');
    const options = page.getByRole('option');
    if (width <= 375) {
      const top = (await notice(page).boundingBox()).y;
      for (const field of [page.getByTestId('contact-method-label'), combo]) {
        const box = await field.boundingBox();
        expect(box.y + box.height).toBeLessThanOrEqual(top);
      }
      expect(await page.evaluate(() => scrollY)).toBe(0);
    }
    for (const mode of ['Enter', 'Space', 'click', 'ArrowDown']) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.getByLabel('Имя', { exact: true }).focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(combo).toBeFocused();
      if (mode === 'click') {
        await combo.click();
      } else {
        await page.keyboard.press(mode);
      }
      await expect(options).toHaveCount(4);
      const menu = await page.getByTestId('site-header').boundingBox();
      const list = await page.getByRole('listbox').boundingBox();
      expect(list.y).toBeGreaterThanOrEqual(menu.y + menu.height);
      expect(list.y + list.height).toBeLessThanOrEqual((await notice(page).boundingBox()).y);
      for (const [index, option] of (await options.all()).entries()) {
        if (index) {
          await page.keyboard.press('ArrowDown');
        }
        await expect(option).toHaveClass(/active/);
        await expect.poll(() => isUncovered(option), { message: mode + ' option ' + index }).toBe(true);
      }
      await page.keyboard.press('Escape');
    }
    for (const name of ['Написать в Telegram', 'Написать в Макс', 'Написать в WhatsApp', 'Позвонить']) {
      await combo.click();
      await page.getByRole('option', { name }).click();
      await expect(combo).toHaveText(name);
      await expect(page.getByLabel('Ваш username в Telegram')).toBeVisible({ visible: name.endsWith('Telegram') });
    }
  });
}

test('mobile booking button sits above the open notice', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'tablet-chrome');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 3));
  const booking = page.getByTestId('mobile-booking');
  await expect(booking).toHaveAttribute('aria-hidden', 'false');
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
  const lead = form === 'lead';
  const panel = page.getByTestId(lead ? 'lead-panel' : 'newsletter-form');
  if (lead) {
    await panel.getByLabel('Имя', { exact: true }).fill('Анна');
    await panel.getByRole('combobox').click();
    await panel.getByRole('option', { name: 'Написать в WhatsApp' }).click();
  }
  await panel.getByLabel(lead ? 'Телефон' : 'Номер телефона', { exact: true }).fill('9991234567');
  await panel.getByRole('button', { name: lead ? 'Отправить' : 'Подписаться на рассылку' }).click();

  const success = panel.getByTestId('form-success');
  await expect(success).toBeVisible();
  await expect(success).toBeInViewport({ ratio: 1 });
  const header = await page.getByTestId('site-header').boundingBox();
  const box = await success.boundingBox();
  const banner = await notice(page).boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
  if (banner) {
    expect(box.y + box.height).toBeLessThanOrEqual(banner.y);
  }
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({
    form_type: form,
    phone: '+7 (999) 123-45-67',
    ...(lead ? { name: 'Анна', service: 'WhatsApp' } : {}),
    utm: { utm_source: 'test', utm_medium: 'cpc' },
  });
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
