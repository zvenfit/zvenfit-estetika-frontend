'use strict';

const { test, expect } = require('@playwright/test');
const { blockNoisyRequests, waitForVisualStable } = require('./helpers');
const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

function isDesktop(testInfo) {
  return testInfo.project.name === 'desktop-chrome';
}

function heroBooking(page) {
  return page.getByTestId('home-hero').getByRole('link', { name: 'Записаться на консультацию' });
}

async function expectServicesScreenshot(page, filename) {
  const services = page.getByTestId('services');
  await expect(services).toBeVisible();
  // The full tab extends far beyond the mobile viewport. Load its offscreen photos before capture.
  await services.getByRole('img').evaluateAll(images => Promise.all(images.map(image => {
    image.loading = 'eager';
    return image.decode();
  })));
  await waitForVisualStable(page);
  await expect(services).toHaveScreenshot(filename);
}

function pageWidth(page) {
  return page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
}

test.beforeEach(async ({ page, baseURL }) => {
  await blockNoisyRequests(page, baseURL);
});

for (const path of ['/', '/form/']) {
  test(`mobile logo stays compact without stylesheets on ${path}`, async ({ page, isMobile }) => {
    test.skip(!isMobile);
    await page.route('**/*.css*', route => route.abort());
    // Supply the large SVG dimensions locally so the test needs no CDN.
    await page.route(`${assetsCdnBase}/**`, route => route.abort());
    await page.route(`${assetsCdnBase}/images/logo/logo-mark.svg`, route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1834" height="673"/>',
    }));
    await page.goto(path);

    const logo = page.getByTestId('mobile-logo');
    await logo.evaluate(image => image.decode());
    await expect(logo).toBeInViewport({ ratio: 1 });
    expect(await logo.boundingBox()).toMatchObject({ width: 150, height: 55 });
  });
}

test.describe('home', () => {
  test('hero block', { tag: '@visual' }, async ({ page }, testInfo) => {
    await page.goto('/');
    await waitForVisualStable(page);

    const hero = page.getByTestId(isDesktop(testInfo) ? 'home-hero' : 'home-hero-content');
    await expect(hero).toHaveScreenshot('home-hero.png');
  });

  test('hero CTA is topmost and navigates', async ({ page }) => {
    await page.goto('/');

    const cta = heroBooking(page);
    await expect(cta).toBeVisible();
    const receivesPointer = await cta.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const target = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return target === element || element.contains(target);
    });
    expect(receivesPointer).toBe(true);

    await cta.click();
    await expect(page).toHaveURL(/\/form\/$/);
  });

  test('320px mobile layout fits and primary controls are touch-sized', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');

    await expect(page.getByRole('tab', { name: 'Аппаратные для лица' })).toHaveCSS('min-height', '44px');
    const previous = page.getByTestId('equipment-mobile').getByRole('button', { name: 'previous slide' });
    await expect(previous).toHaveCSS('min-height', '44px');

    const footer = page.getByRole('contentinfo');
    const socialLinks = await footer.getByTestId('footer-socials').boundingBox();
    const phoneLink = await footer.getByRole('link', { name: '+7 (968) 844-00-88' }).boundingBox();
    const layout = await pageWidth(page);
    expect(layout.document).toBe(layout.viewport);
    expect(Math.round(socialLinks.x + socialLinks.width)).toBeLessThanOrEqual(layout.viewport);
    expect(Math.round(phoneLink.height)).toBeGreaterThanOrEqual(44);

    const booking = page.getByTestId('mobile-booking');
    await expect(booking).toHaveAttribute('aria-hidden', 'true');
    await page.getByTestId('benefits').scrollIntoViewIfNeeded();
    await expect(booking).toHaveAttribute('aria-hidden', 'false');
    await booking.click();
    await expect(page).toHaveURL(/\/form\/$/);
  });

  test('mobile menu and FAQ remain tappable', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');

    const menuToggle = page.getByRole('button', { name: 'Меню' });
    await menuToggle.click();
    await expect(menuToggle).toHaveAttribute('aria-expanded', 'true');
    const servicesLink = page.getByRole('link', { name: 'Услуги', exact: true });
    await expect(servicesLink).toBeVisible();

    await servicesLink.click();
    await expect(page).toHaveURL(/#services$/);
    const services = page.getByTestId('services');
    await expect(services).toBeVisible();
    await expect(services).toBeInViewport();

    const name = 'Как вы обеспечиваете стерильность?';
    const question = page.getByRole('button', { name });
    await question.scrollIntoViewIfNeeded();
    await question.click();
    await expect(question).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('navigation', { name })).toBeVisible();
  });

  test('page remains fluid through responsive breakpoints', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');

    for (const width of [280, 320, 390, 479, 480, 640, 767, 768, 991, 992, 1024, 1200, 1399, 1400]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');

      const layout = await pageWidth(page);
      expect(layout.document, `home page overflow at ${width}px`).toBe(layout.viewport);
      if (width <= 479) {
        const cta = await heroBooking(page).boundingBox();
        expect(Math.round(cta.height), `hero CTA wraps at ${width}px`).toBeLessThanOrEqual(48);
      }
    }
  });

  test('why-us cards stay in document flow while scrolling', async ({ page }) => {
    await page.goto('/');

    const benefits = page.getByTestId('benefits');
    await benefits.scrollIntoViewIfNeeded();
    const motionState = await benefits.getByTestId('benefit-card').evaluateAll((cards) => (
      cards.slice(0, 3).map((card) => {
        const style = getComputedStyle(card);
        return { opacity: style.opacity, transform: style.transform };
      })
    ));

    expect(motionState).toEqual([
      { opacity: '1', transform: 'none' },
      { opacity: '1', transform: 'none' },
      { opacity: '1', transform: 'none' },
    ]);
  });

  test('services switch between face and body treatments', async ({ page }) => {
    await page.goto('/#services');
    const services = page.getByTestId('services');
    const face = services.getByRole('tabpanel', { name: 'Аппаратные для лица' });
    const body = services.getByRole('tabpanel', { name: 'Аппаратные для тела' });
    await expect(face).toBeVisible();
    await services.getByRole('tab', { name: 'Аппаратные для тела' }).click();
    await expect(body).toBeVisible();
    await expect(face).toBeHidden();
    await services.getByRole('tab', { name: 'Аппаратные для лица' }).click();
    await expect(face).toBeVisible();
    await expect(body).toBeHidden();
  });

  test('services — face tab', { tag: '@visual' }, async ({ page }) => {
    await page.goto('/#services');
    await expectServicesScreenshot(page, 'home-services-face.png');
  });

  test('services — body tab', { tag: '@visual' }, async ({ page }) => {
    await page.goto('/#services');
    const services = page.getByTestId('services');
    const name = 'Аппаратные для тела';
    await services.getByRole('tab', { name }).click();
    await expect(services.getByRole('tabpanel', { name })).toBeVisible();
    await expectServicesScreenshot(page, 'home-services-body.png');
  });

  test('apparatus section', { tag: '@visual' }, async ({ page }, testInfo) => {
    await page.goto('/#about');

    const desktop = isDesktop(testInfo);
    const equipment = page.getByTestId(desktop ? 'equipment-desktop' : 'equipment-mobile');
    await equipment.scrollIntoViewIfNeeded();
    await waitForVisualStable(page);
    await expect(equipment).toBeVisible();
    await expect(equipment).toHaveScreenshot(desktop ? 'home-equipment.png' : 'home-equipment-mobile.png');
  });
});

test.describe('form page', () => {
  test('phone mask loads from CDN and formats input', async ({ page }) => {
    await page.goto('/form/');

    const phone = page.getByLabel('Телефон', { exact: true });
    await phone.fill('9991234567');

    await expect(phone).toHaveValue('+7 (999) 123-45-67');
  });

  test('hero + form layout', { tag: '@visual' }, async ({ page }) => {
    await page.goto('/form/');
    await waitForVisualStable(page);

    const layout = page.getByTestId('lead-layout');
    await expect(layout).toBeVisible();
    await expect(layout).toHaveScreenshot('form-main.png');
  });

  test('320px form keeps usable side gutters', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/form/');

    const panel = page.getByTestId('lead-panel');
    const form = await panel.boundingBox();
    const input = await panel.getByLabel('Имя', { exact: true }).boundingBox();
    const layout = await pageWidth(page);
    expect(layout.document).toBe(layout.viewport);
    expect(form.x).toBeGreaterThanOrEqual(0);
    expect(form.x + form.width).toBeLessThanOrEqual(layout.viewport);
    expect(input.x).toBeGreaterThan(form.x);
    expect(input.x + input.width).toBeLessThan(form.x + form.width);
    await expect(page.getByRole('link', { name: 'Назад', exact: true })).toBeVisible();

    const contactMethod = panel.getByRole('combobox', { name: 'Как с вами связаться?' });
    await expect(contactMethod).toHaveText('Выберите способ связи');
    await expect(contactMethod).toHaveCSS('height', '50px');
    await contactMethod.click();
    await expect(contactMethod).toHaveAttribute('aria-expanded', 'true');
    const options = panel.getByRole('listbox').getByRole('option');
    await expect(options).toHaveCount(4);
    await expect(options.first()).toHaveCSS('min-height', '44px');
  });

  test('form remains fluid through responsive breakpoints', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome');

    for (const width of [280, 320, 390, 479, 480, 640, 767, 768, 991, 992, 1024, 1200, 1399, 1400]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/form/');

      const layout = await pageWidth(page);
      expect(layout.document, `form page overflow at ${width}px`).toBe(layout.viewport);
    }
  });
});
