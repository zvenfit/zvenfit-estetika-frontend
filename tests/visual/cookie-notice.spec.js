'use strict';

const { test, expect } = require('@playwright/test');

const key = 'zvenfit_cookie_notice_v1';
const notice = page => page.locator('[data-cookie-consent]');
const dismiss = page => notice(page).getByRole('button', { name: 'Понятно', exact: true });

test.beforeEach(async ({ page, baseURL }) => {
  // Keep analytics bootstrap code and form handlers, without contacting external services.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) {
      return route.continue();
    }
    if (url.pathname.endsWith('/webflow.min.css')) {
      return route.fulfill({
        contentType: 'text/css',
        body: '*{box-sizing:border-box}body{margin:0}.w-input{display:block;width:100%}.w-dropdown-list{display:none}',
      });
    }
    if (url.pathname.endsWith('/imask-7.6.1.min.js')) {
      return route.fulfill({ path: 'node_modules/imask/dist/imask.min.js', contentType: 'application/javascript' });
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

test('dismissal works when storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await page.goto('/form/');
  await dismiss(page).click();
  await expect(notice(page)).toBeHidden();
  await page.reload();
  await expect(notice(page)).toBeVisible();
});

test('open notice leaves active contact options accessible with the keyboard', async ({ page }) => {
  for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/form/');
    await expect(notice(page)).toBeVisible();
    await page.getByRole('combobox').focus();
    for (const option of await page.locator('[role="option"]').all()) {
      await page.keyboard.press('ArrowDown');
      await expect(option).toHaveClass(/active/);
      expect(await option.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
    }
  }
});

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

for (const form of ['lead', 'newsletter']) {
  for (const closed of [false, true]) {
    test(form + ' keeps UTM and events with the notice ' + (closed ? 'closed' : 'open'), async ({ page }) => {
      const submissions = [];
      await page.route('https://example.invalid/lead', route => {
        submissions.push(route.request().postDataJSON());
        return route.fulfill({ status: 202, json: { ok: true, submission_id: 'synthetic' } });
      });
      const lead = form === 'lead';
      await page.goto((lead ? '/' : '/form/') + '?utm_source=test&utm_medium=cpc');
      if (closed) {
        await dismiss(page).click();
      }
      await page.goto(lead ? '/form/' : '/');
      await expect(notice(page)).toBeVisible({ visible: !closed });
      if (lead) {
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
    });
  }
}
