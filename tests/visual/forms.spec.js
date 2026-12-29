'use strict';

const { test, expect } = require('@playwright/test');
const { blockNoisyRequests } = require('./helpers');

test.beforeEach(async ({ page, baseURL }) => {
  await blockNoisyRequests(page, baseURL);
});

test('lead form submits once and shows the accepted state', async ({ page, isMobile }) => {
  let requests = 0;
  let payload;
  await page.route('https://example.invalid/lead', async (route) => {
    requests += 1;
    payload = route.request().postDataJSON();
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, notification: 'pending' }),
    });
  });
  await page.goto('/form/');

  const panel = page.getByTestId('lead-panel');
  await panel.getByLabel('Имя', { exact: true }).fill('Анна');
  await panel.getByLabel('Телефон', { exact: true }).fill('9991234567');
  const contactMethod = panel.getByRole('combobox', { name: 'Как с вами связаться?' });
  await expect(contactMethod).toHaveCSS('color', 'rgb(153, 153, 153)');
  await contactMethod.click();
  await panel.getByRole('option', { name: 'Написать в WhatsApp' }).click();
  await expect(contactMethod).toHaveCSS('color', 'rgb(22, 22, 22)');
  const submit = panel.getByRole('button', { name: 'Отправить' });
  if (isMobile) {
    // Reproduce scrolling down to the button before the tall form collapses.
    await submit.evaluate(button => button.scrollIntoView({ block: 'center' }));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  }
  await submit.click();

  const success = panel.getByTestId('form-success');
  await expect(success).toBeVisible();
  await expect(success).toBeInViewport({ ratio: 1 });
  const menu = await page.getByTestId('site-header').filter({ visible: true }).boundingBox();
  expect((await success.boundingBox()).y).toBeGreaterThanOrEqual(menu.y + menu.height);
  expect(requests).toBe(1);
  expect(payload).toMatchObject({
    form_type: 'lead',
    name: 'Анна',
    phone: '+7 (999) 123-45-67',
    service: 'WhatsApp',
  });
  expect(payload.consents).toEqual({
    version: '2026-08-14-v2',
    personal_data: true,
    marketing: false,
  });
});

test('newsletter explains rate limiting and moves focus to the error', async ({ page }) => {
  let payload;
  await page.route('https://example.invalid/lead', async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'rate_limit_exceeded' }),
    });
  });
  await page.goto('/');

  const newsletter = page.getByTestId('newsletter-form');
  await newsletter.getByLabel('Номер телефона').fill('9991234567');
  const consentLinks = newsletter.getByRole('link');
  await expect(consentLinks).toHaveCount(2);
  for (const link of await consentLinks.all()) {
    await expect(link).toHaveCSS('color', 'rgb(187, 122, 140)');
  }
  await newsletter.getByRole('button', { name: 'Подписаться на рассылку' }).click();

  const error = newsletter.getByTestId('form-error');
  await expect(error).toContainText('Подождите 10 минут');
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport({ ratio: 1 });
  // A fixed notice may cover the message even when its box is inside the viewport.
  await expect.poll(() => error.evaluate(message => {
    const { left, right, top, bottom } = message.getBoundingClientRect();
    return [top + 1, bottom - 1].every(y => message.contains(document.elementFromPoint((left + right) / 2, y)));
  })).toBe(true);
  expect(payload).toMatchObject({
    form_type: 'newsletter',
    phone: '+7 (999) 123-45-67',
  });
  expect(payload.consents).toEqual({
    version: '2026-08-14-v2',
    personal_data: true,
    marketing: true,
  });
});

test('forms have a safe fallback when JavaScript is disabled', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await blockNoisyRequests(page, baseURL);
  await page.goto(`${baseURL}/form/`);

  const fallback = page.getByRole('status').filter({ hasText: 'Для онлайн-записи' });
  await expect(fallback).toBeVisible();
  const form = page.getByTestId('lead-form');
  await expect(form).toHaveCount(1);
  await expect(form).toBeHidden();
  await expect(fallback.getByRole('link')).toHaveAttribute('href', 'tel:+79688440088');

  await context.close();
});
