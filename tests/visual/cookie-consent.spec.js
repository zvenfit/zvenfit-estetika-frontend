'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { consentTestDistDir } = require('../../scripts/build-static.cjs');
const { test, expect, chromium } = require('@playwright/test');

const consentKey = 'zvenfit_estetika_consent';
const attrKey = 'zvenfit_estetika_attribution_v2';
const offProfile = {
  version: null, ttlDays: null, counterId: null, metrikaEnabled: false, utmTarget: 'off',
  attributionTtlDays: null, campaigns: [], goals: {}, metrikaStorageKeys: [], metrikaCookies: [],
};
const routeFiles = new Map([['/', 'index.html'], ['/form/', 'form/index.html'], ['/404.html', '404.html'],
  ['/privacy/', 'privacy/index.html'], ['/personal-data-processing/', 'personal-data-processing/index.html']]);
const testProfileTag = /(<script id="zvenfit-cookie-profile" type="application\/json">)[^<]+/;
const withoutAnalytics = html => html.replace(testProfileTag, (_, opening) => opening + JSON.stringify(offProfile));
const profile = process.env.ZVENFIT_CONSENT_TEST_PROFILE;
const ttl = 180 * 86400000;
const campaign = 'utm_source=test&utm_medium=cpc&utm_campaign=consent-test';
const campaignObject = Object.fromEntries(new URLSearchParams(campaign));
const sdkUrl = 'https://mc.yandex.ru/metrika/tag.js';
const apiUrl = 'https://example.invalid/lead';
const accepted = { status: 202, json: { ok: true, submission_id: 'synthetic-saved-id' } };
const cdn = new URL('https://storage.yandexcloud.net/zvenfit-estetika/');
const cdnIcons = new Set(['favicon-32', 'favicon-32-dark', 'favicon-48', 'apple-touch-180', 'icon-192', 'icon-512']
  .map(name => 'images/logo/' + name + '.png'));
const networkAudits = new WeakMap();
const sdkPosts = new Set(['init', 'hit', 'reachGoal', 'retry'].map(method => 'https://mc.yandex.ru/fixture/' + method));

test.afterEach(() => {
  for (const { unexpected, expectedUnexpected } of networkAudits.get(test.info()) || []) {
    expect(unexpected).toEqual(expect.arrayContaining(expectedUnexpected));
    expect(unexpected).toHaveLength(expectedUnexpected.length);
  }
});

const sdkFixture = `
  window.metrikaCalls = [];
  let retry;
  window.ym = (id, method, ...args) => {
    window.metrikaCalls.push([id, method, ...args]);
    if (method === 'destruct') clearTimeout(retry);
    if (window['disableYaCounter' + id] || method === 'destruct') return;
    const post = (kind, data) => {
      if (!window['disableYaCounter' + id]) fetch('https://mc.yandex.ru/fixture/' + kind, {
        method: 'POST', referrerPolicy: 'no-referrer', mode: 'no-cors', body: JSON.stringify(data),
      }).catch(() => {});
    };
    post(method, args);
    if (method === 'init') retry = setTimeout(() => post('retry', []), 30000);
  };
`;

const panel = page => page.locator('#cookie-consent');
const policy = page => panel(page).getByRole('link', { name: 'cookie и похожие технологии' });
const footerPolicy = page => page.locator('footer a[href="/privacy/"]');
// Exercise repeated decisions in controller fixtures, without a settings control in the page UI.
const revealDecision = page => panel(page).evaluate(element => { element.hidden = false; });
const allow = page => panel(page).getByRole('button', { name: 'Согласен', exact: true });
const deny = page => panel(page).getByRole('button', { name: 'Не согласен', exact: true });
const choice = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), consentKey);
const attribution = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), attrKey);
const calls = page => page.evaluate(() => window.metrikaCalls || []);

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

async function intercept(context, baseURL, options = {}) {
  const requests = { tracker: [], api: [], links: [], unexpected: [], expectedUnexpected: [], nativeLinks: new Set() };
  const info = test.info();
  if (!networkAudits.has(info)) networkAudits.set(info, []);
  networkAudits.get(info).push(requests);
  const origin = new URL(baseURL).origin;
  const assets = new Map(['js', 'css'].flatMap(dir => fs.readdirSync(path.join(consentTestDistDir, dir))
    .map(file => ['/' + dir + '/' + file, dir === 'js' ? 'script' : 'stylesheet'])));
  const localVendor = {
    'jquery-3.5.1.min.js': 'node_modules/jquery/dist/jquery.min.js',
    'imask-7.6.1.min.js': 'node_modules/imask/dist/imask.min.js',
    'webflow.js': 'public/js/webflow.js',
  };
  await context.route('**/*', async route => {
    const request = route.request();
    const raw = request.url();
    const url = new URL(raw);
    const type = request.resourceType();
    const method = request.method();
    const sdk = raw === sdkUrl && type === 'script' && method === 'GET';
    if (raw === apiUrl && type === 'fetch' && method === 'POST') {
      requests.api.push(request.postDataJSON());
      return route.fulfill(options.form ? await options.form() : accepted);
    }
    if (sdk || sdkPosts.has(raw) && type === 'fetch' && method === 'POST') {
      requests.tracker.push({ url: raw, body: request.postData(), headers: request.headers(), started: Date.now() });
      if (sdk) {
        if (options.sdk) await options.sdk.promise;
        return route.fulfill(options.sdkResponse?.() || { contentType: 'application/javascript', body: sdkFixture });
      }
      return route.fulfill({ status: 204 });
    }
    if (url.origin === origin && method === 'GET' && (
      (type === 'document' && request.isNavigationRequest() && routeFiles.has(url.pathname)) ||
      (assets.get(url.pathname) === type && /^\?v=asset-[\da-f]{24}$/.test(url.search)) ||
      (type === 'fetch' && url.pathname === '/robots.txt' && !url.search) ||
      (type === 'other' && url.pathname === '/favicon.ico' && !url.search)
    )) return route.continue();
    if (type === 'document' && method === 'GET' && request.isNavigationRequest() && requests.nativeLinks.has(raw)) {
      requests.links.push(raw);
      return route.fulfill({ contentType: 'text/plain', body: 'Тестовая навигация' });
    }
    if (url.origin === cdn.origin && url.pathname.startsWith(cdn.pathname) && method === 'GET') {
      const asset = url.pathname.slice(cdn.pathname.length);
      const vendorFile = asset.startsWith('js/') && localVendor[asset.slice(3)];
      if (type === 'script' && vendorFile) {
        return route.fulfill({ path: path.resolve(__dirname, '../..', vendorFile), contentType: 'application/javascript' });
      }
      if (type === 'stylesheet' && asset === 'css/webflow.min.css') {
        // Base Webflow layout for the components exercised offline.
        return route.fulfill({ contentType: 'text/css', body: `
          *{box-sizing:border-box}body{margin:0}
          .w-button{display:inline-block;border:0;cursor:pointer}
          .w-input,.w-select{display:block;width:100%;font-size:14px;line-height:1.42857143}
          .w-dropdown-list{display:none}.w-dropdown-list.w--open{display:block}
          .w-slider-mask{position:relative;overflow:hidden;height:100%;white-space:nowrap}
          .w-slide{position:relative;display:inline-block;width:100%;height:100%;white-space:normal}
        ` });
      }
      if (type === 'stylesheet' && asset === 'css/normalize.min.css' ||
          type === 'image' && /^images\/[\w/.-]+\.(?:svg|png|webp|jpe?g)$/.test(asset) ||
          type === 'other' && cdnIcons.has(asset) ||
          type === 'font' && /^fonts\/[\w/.-]+\.woff2$/.test(asset)) {
        return route.abort();
      }
    }
    requests.unexpected.push({ url: raw, type });
    return route.abort();
  });
  return requests;
}

async function monitorStorage(context) {
  await context.addInitScript(() => {
    window.storageOperations = [];
    for (const method of ['getItem', 'setItem', 'removeItem']) {
      const native = Storage.prototype[method];
      Storage.prototype[method] = function (key, value) {
        window.storageOperations.push([this === localStorage ? 'local' : 'session', method, key, value ?? null]);
        return native.apply(this, arguments);
      };
    }
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(Document.prototype, 'cookie', {
      get() {
        window.storageOperations.push(['cookie', 'getItem']);
        return descriptor.get.call(this);
      },
      set(value) {
        window.storageOperations.push(['cookie', 'setItem', value]);
        descriptor.set.call(this, value);
      },
    });
  });
}

async function fillForm(page, kind, click = locator => locator.click()) {
  const form = page.locator(kind === 'lead' ? '#wf-form-tg-send' : '#wf-form-Form');
  if (kind === 'lead') {
    await form.locator('[name="name"]').fill('Тест');
    await click(page.locator('#custom-select'));
    await click(page.locator('[data-value="Позвонить"]'));
  }
  await form.locator('[name="phone"]').fill('9991234567');
  return form.locator('[type="submit"]');
}

async function assertOptionalStorageUnused(page, verdict = null) {
  const operations = await page.evaluate(() => window.storageOperations);
  const keys = ['zvenfit_attribution', 'zvenfit_attr', attrKey, '_ym_uid', '_ym_d', '_ym_retryReqs'];
  const cookies = ['zvenfit_attr', '_ym_uid', '_ym_d', '_ym_isad', '_ym_visorc'];
  const allowed = ([area, method, key, value]) => {
    if (area === 'cookie') {
      return method === 'setItem' && /; Max-Age=0; Path=\/$/.test(key) && cookies.includes(key.split('=')[0]);
    }
    if (area === 'local' && key === consentKey + '_refusal') return method !== 'setItem';
    if (method === 'removeItem') return keys.includes(key);
    if (area !== 'local' || key !== consentKey) return false;
    return method === 'getItem' || (verdict !== null && method === 'setItem' && JSON.parse(value).choice === verdict);
  };
  expect(operations.filter(operation => !allowed(operation))).toEqual([]);
}

test('E01 clean and denied visits only touch the decision and exact cleanup keys', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await monitorStorage(context);
  for (const route of ['/', '/form/']) {
    await page.goto(route + '?' + campaign);
    await expect(deny(page)).toBeVisible();
    await assertOptionalStorageUnused(page);
    await deny(page).click();
    await expect(panel(page)).toBeHidden();
    await assertOptionalStorageUnused(page, 'denied');
    await page.reload();
    await expect(panel(page)).toBeHidden();
    expect((await choice(page)).choice).toBe('denied');
    await assertOptionalStorageUnused(page);
    await page.evaluate(key => localStorage.removeItem(key), consentKey);
  }
  expect(observed.tracker).toEqual([]);
  expect(observed.unexpected).toEqual([]);
  expect(observed.api).toEqual([]);
});

test('E01 no-JS phones and disclosure work on clean and previously granted profiles on both routes', async ({ browser, baseURL }) => {
  for (const route of ['/', '/form/']) {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL, serviceWorkers: 'block' });
    try {
      const observed = await intercept(context, baseURL);
      const page = await context.newPage();
      await page.goto(route + '?' + campaign);
      expect(await choice(page)).toBeNull();
      await expect(panel(page)).toBeHidden();
      await expect(page.locator('.form-noscript a')).toHaveAttribute('href', 'tel:+79688440088');
      await page.evaluate(({ consentKey, ttl }) => {
        const decidedAt = Date.now();
        localStorage.setItem(consentKey, JSON.stringify({
          version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
        }));
      }, { consentKey, ttl });
      await page.reload();
      await expect(panel(page)).toBeHidden();
      await expect(page.locator('.form-noscript a')).toHaveAttribute('href', 'tel:+79688440088');
      expect(await attribution(page)).toBeNull();
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
      expect(await context.cookies()).toEqual([]);
      await footerPolicy(page).click();
      await expect(page.locator('#cookies [data-cookie-active]')).toBeVisible();
      await expect(page.locator('#cookies')).toContainText('180 суток');
      await expect(page.locator('#cookies')).toContainText('Отзыв согласия можно направить оператору');
      expect(observed.tracker).toEqual([]);
      expect(observed.unexpected).toEqual([]);
      expect(observed.api).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('E01 network audit distinguishes background requests from allowed native links', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/form/');
  const hit = page.waitForResponse('https://mc.yandex.ru/fixture/hit');
  await allow(page).click();
  await hit;
  const mapUrl = await page.locator('a[href*="yandex.com/maps/"]').first().getAttribute('href');
  observed.nativeLinks.add(mapUrl);
  const adUrls = ['https://googleadservices.com/fixture', 'https://googlesyndication.com/fixture'];
  observed.expectedUnexpected.push(...[mapUrl, ...adUrls].map(url => ({ url, type: 'fetch' })));
  await page.evaluate(urls => Promise.allSettled(urls.map(url => fetch(url, { mode: 'no-cors' }))), [mapUrl, ...adUrls]);
  expect(observed.links).toEqual([]);
  expect(observed.unexpected.map(request => request.url).sort()).toEqual([...adUrls, mapUrl].sort());
});

test('E02 invalid records and storage exceptions fail closed', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await monitorStorage(context);
  await page.goto('/?' + campaign);
  const record = await page.evaluate(ttl => {
    const decidedAt = Date.now();
    return { version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl };
  }, ttl);
  const invalidRecords = [
    '{malformed',
    JSON.stringify({ ...record, version: 'old-text' }),
    JSON.stringify({ ...record, decidedAt: record.decidedAt + ttl, expiresAt: record.expiresAt + ttl }),
    JSON.stringify({ ...record, decidedAt: record.decidedAt - ttl, expiresAt: record.expiresAt - ttl }),
    JSON.stringify({ ...record, expiresAt: record.expiresAt + 1000 }),
    JSON.stringify({ ...record, trackingId: 'extra-field' }),
  ];
  for (const [index, invalid] of invalidRecords.entries()) {
    await page.evaluate(({ consentKey, invalid }) => localStorage.setItem(consentKey, invalid), { consentKey, invalid });
    await page.goto((index % 2 ? '/form/' : '/') + '?' + campaign);
    await expect(panel(page)).toBeVisible();
    expect(await page.evaluate(() => window.__ZVENFIT_ATTRIBUTION.forForm(window.__ZVENFIT_COOKIE_CONSENT.getGrant()))).toBeNull();
    await assertOptionalStorageUnused(page);
  }
  await page.evaluate(({ consentKey, record }) => {
    localStorage.removeItem(consentKey);
    localStorage.setItem(consentKey + '_refusal', JSON.stringify(record));
  }, { consentKey, record });
  await page.reload();
  await expect(panel(page)).toBeVisible();
  expect(await choice(page)).toBeNull();

  await page.evaluate(({ consentKey, record }) => localStorage.setItem(consentKey, JSON.stringify(record)), { consentKey, record });
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new Error('read only'); };
    Storage.prototype.removeItem = () => { throw new Error('read only'); };
  });
  await page.reload();
  await expect(panel(page)).toContainText('Не удалось сохранить выбор');
  await allow(page).click();
  await expect(panel(page)).toContainText('Аналитика выключена.');
  expect(observed.tracker).toEqual([]);
  await expect(page.locator('a[href^="tel:"]').first()).toBeAttached();
});

test('E02 throwing reads keep forms available', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.addInitScript(() => { Storage.prototype.getItem = () => { throw new Error('storage disabled'); }; });
  await page.goto('/form/?' + campaign);
  await expect(panel(page)).toContainText('Аналитика выключена.');
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  expect(observed.api).toHaveLength(1);
  expect(observed.api[0]).not.toHaveProperty('utm');
  expect(observed.tracker).toEqual([]);
});

test('E03 SDK waits for consent and is reused for a single manual hit on repeated selection', async ({ page, context, baseURL }) => {
  const sdk = deferred();
  const observed = await intercept(context, baseURL, { sdk });
  await page.goto('/');
  expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('engagement_30s'))).toBe(false);
  await allow(page).dblclick();
  await expect.poll(() => observed.tracker.length).toBe(1);
  expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('engagement_30s'))).toBe(false);
  sdk.resolve();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  const first = await choice(page);
  await revealDecision(page);
  await allow(page).click();
  expect(await choice(page)).toEqual(first);
  await expect.poll(async () => (await calls(page)).map(call => call[1]).filter(method => method !== 'reachGoal'))
    .toEqual(['init', 'hit']);
  expect(observed.tracker.filter(request => request.url === sdkUrl)).toHaveLength(1);
  expect(observed.tracker[0].headers.referer).toBeUndefined();
});

test('E03/E08 resumes a cached page after browser data is reset without sending again', async ({ baseURL }, testInfo) => {
  const browser = await chromium.launch({
    ...testInfo.project.use.launchOptions, channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'],
  });
  try {
    const context = await browser.newContext({ baseURL, viewport: testInfo.project.use.viewport, serviceWorkers: 'block' });
    const page = await context.newPage();
    const observed = await intercept(context, baseURL);
    await context.addInitScript(() => {
      window.pageShows = [];
      window.addEventListener('pageshow', event => window.pageShows.push(event.persisted));
    });
    await page.goto('/form/');
    const hit = page.waitForResponse('https://mc.yandex.ru/fixture/hit');
    await allow(page).click();
    await hit;
    await page.goto('/privacy/');
    const other = await context.newPage();
    const otherHit = other.waitForResponse('https://mc.yandex.ru/fixture/hit');
    await other.goto('/form/');
    await otherHit;
    const devtools = await context.newCDPSession(other);
    await devtools.send('Storage.clearDataForOrigin', { origin: baseURL, storageTypes: 'cookies,local_storage' });
    const before = observed.tracker.length;
    await page.goBack({ waitUntil: 'commit' });
    await expect.poll(() => page.evaluate(() => window.pageShows)).toEqual([false, true]);
    expect(await choice(page)).toBeNull();
    expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
    expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('contact_click', { contact_method: 'phone' }))).toBe(false);
    expect(await page.evaluate(() => window.disableYaCounter123456)).toBe(true);
    expect(await calls(page)).toEqual([
      [123456, 'init', expect.any(Object)], [123456, 'hit', '/form/', { referer: '' }], [123456, 'destruct'],
    ]);
    await page.evaluate(() => fetch('/robots.txt'));
    expect(observed.tracker).toHaveLength(before);
    await expect(panel(page)).toBeVisible();
  } finally {
    await browser.close();
  }
});

test('E04 revocation cleans exact storage keys and disables pending SDK retries', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await monitorStorage(context);
  await page.clock.install();
  await page.goto('/?' + campaign);
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  await expect.poll(() => observed.tracker.filter(request => request.url.endsWith('/hit')).length).toBe(1);
  await revealDecision(page);
  await page.evaluate(({ attrKey }) => {
    for (const key of ['zvenfit_attr', 'zvenfit_attribution', attrKey, '_ym_uid', '_ym_retryReqs', 'unrelated']) {
      localStorage.setItem(key, 'fixture');
      sessionStorage.setItem(key, 'fixture');
    }
    document.cookie = 'zvenfit_attr=fixture; Path=/';
    document.cookie = '_ym_uid=fixture; Path=/';
    document.cookie = 'unrelated=keep; Path=/';
    window.storageOperations.length = 0;
  }, { attrKey });
  await deny(page).click({ trial: true });
  await page.evaluate(() => fetch('/robots.txt'));
  await deny(page).evaluate(button => {
    button.addEventListener('click', () => { window.callsAtRefusal = window.metrikaCalls.length; },
      { capture: true, once: true });
  });
  const before = observed.tracker.length;
  await deny(page).click();
  expect(await page.evaluate(() => window.disableYaCounter123456)).toBe(true);
  expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
  expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('contact_click', { contact_method: 'phone' }))).toBe(false);
  const operations = await page.evaluate(() => window.storageOperations);
  for (const key of ['zvenfit_attr', 'zvenfit_attribution', attrKey, '_ym_uid', '_ym_retryReqs']) {
    expect(operations).toEqual(expect.arrayContaining([
      ['local', 'removeItem', key, null],
      ['session', 'removeItem', key, null],
    ]));
    expect(operations.some(([, method, name]) => method === 'getItem' && name === key)).toBe(false);
  }
  expect((await context.cookies()).map(cookie => cookie.name)).toEqual(['unrelated']);
  expect(await page.evaluate(() => [localStorage.getItem('unrelated'), sessionStorage.getItem('unrelated')])).toEqual(['fixture', 'fixture']);
  await page.clock.fastForward(30000);
  expect(await page.evaluate(() => window.metrikaCalls.slice(window.callsAtRefusal))).toEqual([[123456, 'destruct']]);
  const unexpected = baseURL + '/fixture-unexpected';
  observed.expectedUnexpected.push({ url: unexpected, type: 'fetch' });
  await page.evaluate(url => fetch(url, { method: 'POST' }).catch(() => {}), unexpected);
  expect(observed.unexpected).toEqual(observed.expectedUnexpected);
  await page.evaluate(() => fetch('/robots.txt'));
  expect(observed.tracker).toHaveLength(before);
  expect(observed.tracker.some(request => request.url.endsWith('/retry'))).toBe(false);
  await page.reload();
  await expect(panel(page)).toBeHidden();
  expect(await attribution(page)).toBeNull();
  expect(observed.tracker).toHaveLength(before);
  expect(observed.unexpected).toEqual(observed.expectedUnexpected);
  expect(observed.api).toEqual([]);
});

test('E04 a failed refusal write still disables the SDK and removes the older grant', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/');
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).some(call => call[1] === 'hit')).toBe(true);
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new Error('write failed');
      return write.call(this, name, value);
    };
  }, consentKey);
  await revealDecision(page);
  await deny(page).click();
  await expect(panel(page)).toContainText('Не удалось сохранить выбор');
  expect(await choice(page)).toBeNull();
  expect(await page.evaluate(() => window.disableYaCounter123456)).toBe(true);
  await page.reload();
  await expect(panel(page)).toBeVisible();
  expect(await calls(page)).toEqual([]);
});

for (const failedMethod of ['setItem', 'getItem']) {
  test(`E04 stops an active SDK when reacceptance fails at ${failedMethod}`, async ({ page, context, baseURL }) => {
    const observed = await intercept(context, baseURL);
    await page.clock.install();
    await page.goto('/form/');
    await allow(page).click();
    await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
    await revealDecision(page);
    await page.evaluate(({ consentKey, failedMethod }) => {
      const read = Storage.prototype.getItem;
      const write = Storage.prototype.setItem;
      let firstRead = true;
      Storage.prototype.getItem = function (key) {
        if (key === consentKey && (failedMethod === 'getItem' || firstRead)) {
          firstRead = false;
          throw new Error('consent read failed');
        }
        return read.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === consentKey && failedMethod === 'setItem') throw new Error('consent write failed');
        return write.call(this, key, value);
      };
    }, { consentKey, failedMethod });
    await allow(page).click();
    await expect(panel(page)).toContainText('Не удалось сохранить выбор');
    await page.clock.fastForward(30000);
    await page.evaluate(() => fetch('/robots.txt'));
    expect(observed.tracker.some(request => request.url.endsWith('/retry'))).toBe(false);
    expect(await page.evaluate(() => window.disableYaCounter123456)).toBe(true);
    expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
  });
}

for (const earlyFailure of [false, true]) {
  test(`E04 defers shared cleanup when consent reads fail ${earlyFailure ? 'before' : 'at'} expiry`, async ({ page, context, baseURL }) => {
    await intercept(context, baseURL);
    await page.clock.install();
    await page.addInitScript(({ consentKey, ttl }) => {
      const decidedAt = Date.now() - ttl + 60000;
      localStorage.setItem(consentKey, JSON.stringify({
        version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
      }));
    }, { consentKey, ttl });
    await page.goto('/form/');
    await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
    await page.evaluate(({ consentKey, earlyFailure }) => {
      localStorage.setItem('_ym_uid', 'expired-period');
      sessionStorage.setItem('_ym_uid', 'expired-period');
      document.cookie = '_ym_uid=expired-period; Path=/';
      document.cookie = 'unrelated=keep; Path=/';
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === consentKey && this === localStorage) throw new Error('consent read failed');
        return read.call(this, key);
      };
      window.restoreConsentRead = () => { Storage.prototype.getItem = read; };
      if (earlyFailure) window.__ZVENFIT_COOKIE_CONSENT.getGrant();
    }, { consentKey, earlyFailure });
    if (earlyFailure) {
      expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
      expect(await page.evaluate(() => localStorage.getItem('_ym_uid'))).toBe('expired-period');
    }
    await page.clock.fastForward(60000);
    expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
    expect(await page.evaluate(() => [localStorage.getItem('_ym_uid'), sessionStorage.getItem('_ym_uid')]))
      .toEqual(['expired-period', null]);
    expect((await context.cookies()).map(cookie => cookie.name).sort()).toEqual(['_ym_uid', 'unrelated']);
    await page.evaluate(() => {
      window.restoreConsentRead();
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(await page.evaluate(() => [localStorage.getItem('_ym_uid'), sessionStorage.getItem('_ym_uid')]))
      .toEqual([null, null]);
    expect((await context.cookies()).map(cookie => cookie.name)).toEqual(['unrelated']);
  });
}

test('E04 resumes interrupted expiry cleanup without a reload', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.clock.install();
  await page.goto('/form/');
  const hit = page.waitForResponse('https://mc.yandex.ru/fixture/hit');
  await page.evaluate(({ consentKey, ttl, attrKey }) => {
    const decidedAt = Date.now() - ttl + 20000;
    localStorage.setItem(consentKey, JSON.stringify({
      version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
    }));
    window.dispatchEvent(new Event('pageshow'));
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of ['_ym_uid', attrKey, 'unrelated']) storage.setItem(key, 'fixture');
    }
    document.cookie = '_ym_uid=fixture; Path=/';
    document.cookie = 'unrelated=fixture; Path=/';
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(document, 'cookie', { ...cookie, set() { throw new Error('blocked cookie'); } });
    const remove = Storage.prototype.removeItem;
    window.removals = 0;
    Storage.prototype.removeItem = function (key) {
      window.removals += 1;
      throw new Error('blocked removal');
    };
    window.restoreRemoval = () => {
      Storage.prototype.removeItem = remove;
      delete document.cookie;
    };
  }, { consentKey, ttl, attrKey });
  await hit;
  const before = observed.tracker.length;
  await page.clock.fastForward(20001);
  expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
  expect(await page.evaluate(() => localStorage.getItem('_ym_uid'))).toBe('fixture');
  const attempts = await page.evaluate(() => window.removals);
  expect(attempts).toBeGreaterThan(0);
  await page.clock.runFor(100);
  expect(await page.evaluate(() => window.removals)).toBe(attempts);
  await page.bringToFront();
  await page.evaluate(() => {
    window.restoreRemoval();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(attrKey => [localStorage, sessionStorage].map(storage =>
    ['_ym_uid', attrKey, 'unrelated'].map(key => storage.getItem(key))), attrKey))
    .toEqual([[null, null, 'fixture'], [null, null, 'fixture']]);
  expect((await context.cookies()).map(cookie => cookie.name)).toEqual(['unrelated']);
  await page.evaluate(() => fetch('/robots.txt'));
  expect(observed.tracker).toHaveLength(before);
  expect(observed.unexpected).toEqual([]);
  expect(observed.api).toEqual([]);
});

test('E04 a refusal survives failed write and removal when storage recovers', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/');
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).some(call => call[1] === 'hit')).toBe(true);
  await page.evaluate(key => {
    for (const method of ['setItem', 'removeItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (name, value) {
        if (name === key && window.refusalWriteBlocked) throw new Error('storage unavailable');
        return original.call(this, name, value);
      };
    }
    window.refusalWriteBlocked = true;
  }, consentKey);
  await revealDecision(page);
  await deny(page).click();
  expect((await choice(page)).choice).toBe('granted');
  expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
  await page.evaluate(() => {
    window.refusalWriteBlocked = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect((await choice(page)).choice).toBe('denied');
  expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
  expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
});

test('E04 clears a replaced grant before the SDK restarts and preserves new shared data', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/form/');
  const other = await context.newPage();
  await other.goto('/form/');
  await allow(page).click();
  await expect.poll(async () => (await calls(other)).some(call => call[1] === 'hit')).toBe(true);
  await other.evaluate(key => {
    sessionStorage.setItem('_ym_retryReqs', 'old-period');
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (name) {
      if (this === sessionStorage && name === '_ym_retryReqs') throw new Error('temporarily unavailable');
      return remove.call(this, name);
    };
    window.restoreRemoval = () => { Storage.prototype.removeItem = remove; };
    window.consentChanges = [];
    window.addEventListener('storage', event => {
      if (event.isTrusted && event.key === key) {
        event.stopImmediatePropagation();
        window.consentChanges.push({ key, oldValue: event.oldValue, newValue: event.newValue });
      }
    }, true);
  }, consentKey);
  const original = await choice(page);
  await page.evaluate(({ consentKey, attrKey, original, campaignObject }) => {
    const decidedAt = Date.now();
    const next = { ...original, decidedAt, expiresAt: decidedAt + original.expiresAt - original.decidedAt };
    localStorage.setItem(consentKey, JSON.stringify({ ...next, choice: 'denied' }));
    localStorage.setItem(consentKey, JSON.stringify(next));
    localStorage.setItem(attrKey, JSON.stringify({
      version: next.version, consentAt: next.decidedAt, capturedAt: next.decidedAt, params: campaignObject,
    }));
    localStorage.setItem('_ym_uid', 'new-period');
  }, { consentKey, attrKey, original, campaignObject });
  await expect.poll(() => other.evaluate(() => window.consentChanges.length)).toBe(2);
  await other.evaluate(() => {
    for (const change of window.consentChanges) window.dispatchEvent(new StorageEvent('storage', change));
  });
  expect(await other.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
  expect((await calls(other)).map(call => call[1])).toEqual(['init', 'hit', 'destruct']);
  expect(await other.evaluate(() => sessionStorage.getItem('_ym_retryReqs'))).toBe('old-period');
  const saved = await choice(other);
  await revealDecision(other);
  await allow(other).click();
  expect(await choice(other)).toEqual(saved);
  await other.evaluate(() => {
    window.restoreRemoval();
    window.dispatchEvent(new Event('pageshow'));
  });
  await expect.poll(async () => (await calls(other)).map(call => call[1])).toEqual(['init', 'hit', 'destruct', 'init']);
  expect(await other.evaluate(() => [sessionStorage.getItem('_ym_retryReqs'), localStorage.getItem('_ym_uid')]))
    .toEqual([null, 'new-period']);
  if (profile === 'lead-api') expect((await attribution(other)).consentAt).not.toBe(original.decidedAt);
  else expect(await attribution(other)).toBeNull();
});

for (const failedRead of [false, true]) {
  test(`E08 preserves a current grant of another version ${failedRead ? 'through a failed read and expiry' : 'across old documents'}`, async ({ page, context, baseURL }) => {
    await intercept(context, baseURL);
    await page.goto('/form/');
    await page.clock.install();
    await page.evaluate(({ consentKey, ttl }) => {
      const decidedAt = Date.now() - ttl + 60000;
      localStorage.setItem(consentKey, JSON.stringify({
        version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
      }));
      window.dispatchEvent(new Event('pageshow'));
    }, { consentKey, ttl });
    await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
    await page.evaluate(() => sessionStorage.setItem('_ym_retryReqs', 'old document'));
    const current = await context.newPage();
    await current.route(url => url.origin === baseURL && url.pathname === '/form/', async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      const html = (await response.text()).replace('"version":"dev-47-test-v1","ttlDays":180',
        '"version":"dev-47-test-v2","ttlDays":90');
      await route.fulfill({ response, body: html });
    });
    await current.goto('/form/?' + campaign);
    await expect(allow(current)).toBeVisible();
    if (failedRead) {
      await page.evaluate(key => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (this === localStorage && name === key) throw new Error('temporarily unavailable');
          return read.call(this, name);
        };
        window.restoreConsentRead = () => { Storage.prototype.getItem = read; };
      }, consentKey);
    }
    await page.evaluate(() => localStorage.setItem('_ym_retryReqs', 'old-version'));
    await allow(current).click();
    expect(await current.evaluate(() => localStorage.getItem('_ym_retryReqs'))).toBeNull();
    const consent = await choice(current);
    expect(consent.version).toBe('dev-47-test-v2');
    expect(consent.expiresAt - consent.decidedAt).toBe(90 * 86400000);
    const attr = await attribution(current);
    if (profile === 'lead-api') expect(attr.params).toEqual(campaignObject);
    await current.evaluate(() => {
      localStorage.setItem('_ym_uid', 'new document');
      document.cookie = '_ym_uid=new-document; Path=/';
    });
    if (failedRead) {
      await expect.poll(async () => (await calls(page)).at(-1)).toEqual([123456, 'destruct']);
      await page.clock.fastForward(60001);
      expect(await current.evaluate(() => localStorage.getItem('_ym_uid'))).toBe('new document');
      expect(await attribution(current)).toEqual(attr);
      expect((await context.cookies()).find(cookie => cookie.name === '_ym_uid')?.value).toBe('new-document');
      await page.evaluate(() => window.restoreConsentRead());
    }
    const fresh = await context.newPage();
    await fresh.goto('/form/');
    await expect(panel(fresh)).toBeVisible();
    await expect(panel(page)).toBeVisible();
    expect((await calls(page)).at(-1)).toEqual([123456, 'destruct']);
    expect(await page.evaluate(() => sessionStorage.getItem('_ym_retryReqs'))).toBeNull();
    for (const old of [page, fresh]) {
      expect(await old.evaluate(() => {
        window.dispatchEvent(new Event('pageshow'));
        return window.__ZVENFIT_COOKIE_CONSENT.getGrant();
      })).toBeNull();
      expect(await choice(old)).toEqual(consent);
      expect(await attribution(old)).toEqual(attr);
      expect(await old.evaluate(() => localStorage.getItem('_ym_uid'))).toBe('new document');
    }
    expect((await context.cookies()).find(cookie => cookie.name === '_ym_uid').value).toBe('new-document');
    expect(await calls(fresh)).toEqual([]);

    await fresh.evaluate(consentKey => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === consentKey) throw new Error('storage unavailable');
        return write.call(this, key, value);
      };
      window.restoreWrites = () => { Storage.prototype.setItem = write; };
    }, consentKey);
    await deny(fresh).click();
    await expect(panel(fresh)).toContainText('Не удалось сохранить выбор');
    await fresh.evaluate(() => {
      window.restoreWrites();
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(await choice(fresh)).toEqual(consent);
    expect(await attribution(fresh)).toEqual(attr);
    expect(await fresh.evaluate(() => localStorage.getItem('_ym_uid'))).toBe('new document');
    await deny(fresh).click();
    expect((await choice(current)).choice).toBe('denied');
    await expect(panel(current)).toBeVisible();
    expect(await attribution(current)).toBeNull();
  });
}

test('E07 removes expired attribution from a superseded version on a direct visit', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/privacy/');
  await page.evaluate(({ consentKey, attrKey, ttl, campaignObject }) => {
    const decidedAt = Date.now() - 1000;
    const capturedAt = decidedAt - 8 * 86400000;
    localStorage.setItem(consentKey, JSON.stringify({
      version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
    }));
    localStorage.setItem(attrKey, JSON.stringify({
      version: 'superseded-version', consentAt: capturedAt, capturedAt, params: campaignObject,
    }));
  }, { consentKey, attrKey, ttl, campaignObject });
  await page.goto('/form/');
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  expect(await attribution(page)).toBeNull();
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  expect(observed.api[0]).not.toHaveProperty('utm');
});

for (const disabled of [false, true]) {
  test(`E04 retries legacy cleanup with the ${disabled ? 'off' : 'granted'} profile`, async ({ page, context, baseURL }) => {
    await intercept(context, baseURL);
    if (disabled) {
      await page.route(url => url.origin === baseURL && url.pathname === '/form/', async route => {
        const response = await route.fetch({ maxRedirects: 0 });
        const body = (await response.text()).replace(
          /(<script id="zvenfit-cookie-profile" type="application\/json">)[^<]+/,
          (_, opening) => opening + JSON.stringify(offProfile),
        );
        await route.fulfill({ response, body });
      });
    }
    await page.addInitScript(({ consentKey, disabled, ttl }) => {
      if (!disabled) {
        const decidedAt = Date.now();
        localStorage.setItem(consentKey, JSON.stringify({
          version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
        }));
      }
      for (const storage of [localStorage, sessionStorage]) {
        storage.setItem('zvenfit_attr', 'legacy');
        storage.setItem('unrelated', 'keep');
      }
      document.cookie = 'zvenfit_attr=legacy; Path=/';
      const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
      Object.defineProperty(document, 'cookie', { ...cookie, set() { throw new Error('blocked cookie'); } });
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (key) {
        if (key === 'zvenfit_attr') throw new Error('blocked removal');
        return remove.call(this, key);
      };
      const read = Storage.prototype.getItem;
      if (disabled) {
        Storage.prototype.getItem = function (key) {
          if (this === localStorage && key === consentKey) throw new Error('blocked consent read');
          return read.call(this, key);
        };
      }
      window.restoreStorage = () => {
        Storage.prototype.removeItem = remove;
        Storage.prototype.getItem = read;
        delete document.cookie;
      };
    }, { consentKey, disabled, ttl });
    await page.goto('/form/');
    expect(await page.evaluate(() => localStorage.getItem('zvenfit_attr'))).toBe('legacy');
    expect((await context.cookies()).find(cookie => cookie.name === 'zvenfit_attr')?.value).toBe('legacy');
    await page.evaluate(() => {
      window.restoreStorage();
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(await page.evaluate(() => [localStorage, sessionStorage].map(storage =>
      ['zvenfit_attr', 'unrelated'].map(key => storage.getItem(key))))).toEqual([[null, 'keep'], [null, 'keep']]);
    expect((await context.cookies()).some(cookie => cookie.name === 'zvenfit_attr')).toBe(false);
    await expect(panel(page)).toBeHidden();
    if (disabled) {
      expect(await calls(page)).toEqual([]);
      await expect(footerPolicy(page)).toBeVisible();
    } else {
      await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
    }
  });
}

async function openMap(page, observed) {
  const map = page.locator('a[href*="yandex.com/maps/"]').first();
  const href = await map.getAttribute('href');
  observed.nativeLinks.add(href);
  await map.evaluate(link => link.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const [popup] = await Promise.all([page.waitForEvent('popup'), map.click()]);
  await popup.waitForLoadState();
  expect(observed.links).toContain(href);
  await popup.close();
}

test('E05 delayed and failed SDK responses leave forms and native links usable', async ({ page, context, baseURL }) => {
  const sdk = deferred();
  let sdkReply;
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60000));
  const observed = await intercept(context, baseURL, { sdk, sdkResponse: () => sdkReply });
  await page.goto('/form/');
  await allow(page).click();
  await expect.poll(() => observed.tracker.length).toBe(1);
  await (await fillForm(page, 'lead')).press('Enter');
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  await openMap(page, observed);
  expect(await calls(page)).toEqual([]);
  await revealDecision(page);
  await deny(page).click();
  expect(await calls(page)).toEqual([]);
  await revealDecision(page);
  await allow(page).click();
  await page.clock.runFor(1000);
  sdk.resolve();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  expect(observed.tracker.filter(request => request.url === sdkUrl)).toHaveLength(1);

  sdkReply = { status: 503, body: 'unavailable' };
  const failed = page.waitForResponse(sdkUrl);
  await page.reload();
  expect((await failed).status()).toBe(503);
  expect(observed.tracker.filter(request => request.url === sdkUrl)).toHaveLength(2);
  await (await fillForm(page, 'lead')).press('Enter');
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  await openMap(page, observed);
  expect(await calls(page)).toEqual([]);
  expect(observed.api).toHaveLength(2);
});

test('E05 SDK arriving after the virtual deadline does not initialize', async ({ page, context, baseURL }) => {
  const sdk = deferred();
  const observed = await intercept(context, baseURL, { sdk });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60000));
  await page.goto('/form/');
  await allow(page).click();
  await expect.poll(() => observed.tracker.length).toBe(1);
  await page.clock.runFor(5001);
  sdk.resolve();
  await expect.poll(() => page.evaluate(() => typeof window.ym)).toBe('function');
  expect(await calls(page)).toEqual([]);
  expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('form_submitted', { form_type: 'lead' }))).toBe(false);
  expect(observed.tracker.map(request => request.url)).toEqual([sdkUrl]);
});

for (const [kind, route, result, goal] of [
  ['newsletter', '/', '#newsletter-send', 'newsletter_subscribed'],
  ['lead', '/form/', '#tg-send', 'lead_submitted'],
]) {
  test(`E06 ${kind} keeps working and omits late conversions across consent changes`, async ({ page, context, baseURL }) => {
    let reply = deferred();
    const observed = await intercept(context, baseURL, { form: () => reply.promise });
    await page.goto(route + '?' + campaign);
    await (await fillForm(page, kind)).press('Enter');
    await expect.poll(() => observed.api.length).toBe(1);
    await allow(page).click();
    await expect.poll(async () => (await calls(page)).some(call => call[1] === 'hit')).toBe(true);
    reply.resolve(accepted);
    await expect(page.locator(result + ' .success-message')).toBeVisible();
    expect(observed.api[0]).not.toHaveProperty('utm');
    expect((await calls(page)).some(call => call[2] === goal)).toBe(false);

    await page.reload();
    await expect.poll(async () => (await calls(page)).some(call => call[1] === 'hit')).toBe(true);
    reply = deferred();
    await (await fillForm(page, kind)).press('Enter');
    await expect.poll(() => observed.api.length).toBe(2);
    await revealDecision(page);
    await deny(page).click();
    await revealDecision(page);
    await allow(page).click();
    reply.resolve(accepted);
    await expect(page.locator(result + ' .success-message')).toBeVisible();
    expect((await calls(page)).some(call => call[2] === goal)).toBe(false);

    await page.reload();
    await expect.poll(async () => (await calls(page)).some(call => call[1] === 'hit')).toBe(true);
    reply = deferred();
    await (await fillForm(page, kind)).press('Enter');
    await expect.poll(() => observed.api.length).toBe(3);
    reply.resolve(accepted);
    await expect(page.locator(result + ' .success-message')).toBeVisible();
    await expect.poll(async () => (await calls(page)).filter(call => call[2] === goal)).toEqual([
      [123456, 'reachGoal', goal, { form_type: kind }],
    ]);
    await revealDecision(page);
    await deny(page).click();
    await page.reload();
    expect((await choice(page)).choice).toBe('denied');
    reply = deferred();
    await (await fillForm(page, kind)).press('Enter');
    await expect.poll(() => observed.api.length).toBe(4);
    reply.resolve(accepted);
    await expect(page.locator(result + ' .success-message')).toBeVisible();
    expect(await calls(page)).toEqual([]);

    const expectedPayload = {
      submission_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      form_type: kind,
      phone: '+7 (999) 123-45-67',
      website: '',
      consents: { version: '2026-08-14-v2', personal_data: true, marketing: kind === 'newsletter' },
      ...(kind === 'lead' ? { name: 'Тест', service: 'Позвонить', telegram_username: '' } : {}),
    };
    expect(new Set(observed.api.map(payload => payload.submission_id)).size).toBe(4);
    for (const [index, payload] of observed.api.entries()) {
      const allowUtm = profile === 'lead-api' && [1, 2].includes(index);
      expect(payload).toEqual({ ...expectedPayload, ...(allowUtm ? { utm: campaignObject } : {}) });
    }
  });
}

test('E07 allowlists campaigns and keeps query, contact data, and advertising IDs out of the tracker', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/?' + campaign + '&phone=79991234567&yclid=y&gclid=g&fbclid=f#private');
  await allow(page).click();
  await expect.poll(() => observed.tracker.some(request => request.url.endsWith('/hit'))).toBe(true);
  const hit = observed.tracker.find(request => request.url.endsWith('/hit'));
  expect(JSON.parse(hit.body)).toEqual([profile === 'metrika' ? '/?' + campaign : '/', { referer: '' }]);
  expect(hit.headers.referer).toBeUndefined();
  expect(await page.evaluate(() => window.__ZVENFIT_ANALYTICS.track('contact_click', {
    contact_method: 'phone', phone: '79991234567', url: location.href,
  }))).toBe(true);
  await expect.poll(() => observed.tracker.some(request => request.url.endsWith('/reachGoal'))).toBe(true);
  expect(JSON.parse(observed.tracker.find(request => request.url.endsWith('/reachGoal')).body))
    .toEqual(['contact_click', { contact_method: 'phone' }]);
  const prior = await attribution(page);

  for (const rejected of [
    campaign + '&utm_source=test',
    campaign.replace('utm_medium=cpc', 'utm_medium=unknown'),
    campaign.replace('utm_campaign=consent-test', 'utm_campaign=79991234567'),
    campaign + '&utm_content=79991234567',
  ]) {
    await page.goto('/form/?' + rejected);
    await expect.poll(async () => (await calls(page)).find(call => call[1] === 'hit')).toEqual([123456, 'hit', '/form/', { referer: '' }]);
    expect(await attribution(page)).toEqual(prior);
  }
  await page.goto('/form/');
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  if (profile === 'lead-api') {
    expect(observed.api[0].utm).toEqual(campaignObject);
    expect(await attribution(page)).toEqual(prior);
    await page.goto('/?utm_source=test&utm_medium=email&utm_campaign=newsletter&utm_content=link');
    expect((await attribution(page)).params).toEqual({
      utm_source: 'test', utm_medium: 'email', utm_campaign: 'newsletter', utm_content: 'link',
    });
  } else {
    expect(observed.api[0]).not.toHaveProperty('utm');
    expect(await attribution(page)).toBeNull();
  }
});

test('E07 keeps a failed attribution write in the current document and rejects expired stored data', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/form/?' + campaign);
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name !== key) return write.call(this, name, value);
    };
  }, attrKey);
  await allow(page).click();
  expect(await attribution(page)).toBeNull();
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  if (profile === 'lead-api') expect(observed.api[0].utm).toEqual(campaignObject);
  else expect(observed.api[0]).not.toHaveProperty('utm');

  await page.goto('/form/');
  await page.evaluate(({ attrKey, consentKey, campaignObject, ttl }) => {
    const now = Date.now();
    const decidedAt = now - 8 * 86400000;
    localStorage.setItem(consentKey, JSON.stringify({
      version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
    }));
    localStorage.setItem(attrKey, JSON.stringify({
      version: 'dev-47-test-v1', consentAt: decidedAt, capturedAt: now - 7 * 86400000, params: campaignObject,
    }));
  }, { attrKey, consentKey, campaignObject, ttl });
  await page.reload();
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  expect(observed.api[1]).not.toHaveProperty('utm');
});

test('E07 revisiting the same marked URL preserves the timestamp and expired attribution is removed', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.clock.install();
  await page.goto('/form/?' + campaign);
  await allow(page).click();
  const initial = await attribution(page);
  if (profile === 'lead-api') {
    expect(initial.params).toEqual(campaignObject);
    await page.clock.fastForward(60000);
    await page.reload();
    expect(await attribution(page)).toEqual(initial);
    await page.clock.fastForward(7 * 86400000);
    expect(await attribution(page)).toBeNull();
  } else {
    expect(initial).toBeNull();
  }
});

test('E07 expired attribution stays empty through real reloads until a new explicit grant', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/form/?' + campaign);
  await page.addInitScript(({ consentKey, attrKey, ttl, campaignObject, target }) => {
    if (sessionStorage.getItem('expiry-fixture-initialized')) return;
    sessionStorage.setItem('expiry-fixture-initialized', '1');
    const decidedAt = Date.now() - 8 * 86400000;
    localStorage.setItem(consentKey, JSON.stringify({
      version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
    }));
    if (target === 'lead-api') {
      localStorage.setItem(attrKey, JSON.stringify({
        version: 'dev-47-test-v1', consentAt: decidedAt, capturedAt: decidedAt, params: campaignObject,
      }));
    }
  }, { consentKey, attrKey, ttl, campaignObject, target: profile });
  for (let reload = 0; reload < 2; reload += 1) {
    await page.reload();
    expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type)).toBe('reload');
    expect(await attribution(page)).toBeNull();
  }
  await revealDecision(page);
  await deny(page).click();
  await revealDecision(page);
  await allow(page).click();
  if (profile === 'lead-api') expect((await attribution(page)).params).toEqual(campaignObject);
  else expect(await attribution(page)).toBeNull();
});

test('E07 expired attribution stays empty on a history return without BFCache', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + Number(sessionStorage.getItem('fixtureTimeOffset'));
  });
  await page.goto('/form/?' + campaign);
  await allow(page).click();
  if (profile === 'lead-api') expect((await attribution(page)).params).toEqual(campaignObject);
  await page.goto('/privacy/');
  await page.evaluate(() => sessionStorage.setItem('fixtureTimeOffset', String(8 * 86400000)));
  await page.goBack();
  expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type)).toBe('back_forward');
  await expect(panel(page)).toBeHidden();
  expect(await attribution(page)).toBeNull();
  await (await fillForm(page, 'lead')).click();
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  expect(observed.api[0]).not.toHaveProperty('utm');
  await revealDecision(page);
  await deny(page).click();
  await revealDecision(page);
  await allow(page).click();
  if (profile === 'lead-api') expect((await attribution(page)).params).toEqual(campaignObject);
});

test('E07 resumed consent expires stored attribution without capturing the URL again', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.clock.install();
  await page.goto('/form/?' + campaign);
  await allow(page).click();
  const initial = await attribution(page);
  if (profile === 'lead-api') {
    expect(initial.params).toEqual(campaignObject);
  } else {
    expect(initial).toBeNull();
  }
  const sameGrant = await page.evaluate(() => {
    const controller = window.__ZVENFIT_COOKIE_CONSENT;
    const grant = controller.getGrant();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    return controller.getGrant() === grant;
  });
  expect(sameGrant).toBe(true);
  expect(await attribution(page)).toEqual(initial);
  await page.clock.fastForward(7 * 86400000);
  expect(await attribution(page)).toBeNull();
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  expect(await attribution(page)).toBeNull();
});

test('E08 shares the latest consent across tabs and navigation, then expires without restoring legacy UTM', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/');
  const other = await context.newPage();
  await other.goto('/form/');
  await allow(page).click();
  await expect(panel(other)).toBeHidden();
  await Promise.all([page.reload(), other.reload()]);
  await expect(panel(page)).toBeHidden();
  await expect(panel(other)).toBeHidden();
  await revealDecision(other);
  await deny(other).click();
  await expect.poll(() => page.evaluate(() => window.disableYaCounter123456)).toBe(true);
  await page.goto('/form/');
  for (const go of [() => page.goBack(), () => page.goForward()]) {
    await go();
    await expect(panel(page)).toBeHidden();
    expect((await choice(page)).choice).toBe('denied');
    expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
  }

  await other.close();
  await page.clock.install();
  await page.evaluate(({ consentKey, ttl }) => {
    const decidedAt = Date.now() - ttl + 60000;
    localStorage.setItem('zvenfit_attribution', 'legacy');
    sessionStorage.setItem('zvenfit_attr', 'legacy');
    localStorage.setItem(consentKey, JSON.stringify({
      version: 'dev-47-test-v1', choice: 'granted', decidedAt, expiresAt: decidedAt + ttl,
    }));
  }, { consentKey, ttl });
  await page.reload();
  await expect(panel(page)).toBeHidden();
  expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toEqual({ decidedAt: expect.any(Number) });
  await page.clock.fastForward(60000);
  await expect(panel(page)).toBeVisible();
  expect(await choice(page)).toBeNull();
  expect(await page.evaluate(() => [localStorage.getItem('zvenfit_attribution'), sessionStorage.getItem('zvenfit_attr')])).toEqual([null, null]);
  expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
});

test('E09/E13 saves both decisions for exactly 180 days and revisits older versions', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/');
  await deny(page).click();
  const denied = await choice(page);
  expect(denied).toEqual({
    version: 'dev-47-test-v1', choice: 'denied', decidedAt: expect.any(Number), expiresAt: denied.decidedAt + ttl,
  });
  await page.reload();
  await expect(panel(page)).toBeHidden();
  await revealDecision(page);
  await deny(page).click();
  expect(await choice(page)).toEqual(denied);
  await page.evaluate(key => localStorage.removeItem(key), consentKey);
  await page.reload();
  await expect(allow(page)).toBeVisible();
  await allow(page).click();
  const granted = await choice(page);
  expect(granted).toEqual({
    version: 'dev-47-test-v1', choice: 'granted', decidedAt: expect.any(Number), expiresAt: granted.decidedAt + ttl,
  });
  const other = await context.newPage();
  await other.goto('/form/');
  expect(await choice(other)).toEqual(granted);
  await expect(panel(other)).toBeHidden();
  await other.evaluate(key => {
    const current = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...current, version: 'previous-version' }));
  }, consentKey);
  await expect(panel(page)).toBeVisible();
  await other.reload();
  await expect(panel(other)).toBeVisible();
});

test('E09 disabled production configuration keeps the banner hidden and policy accessible', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await monitorStorage(context);
  const disabled = offProfile;
  expect(disabled).toMatchObject({ version: null, counterId: null, metrikaEnabled: false, utmTarget: 'off' });
  for (const route of ['/', '/form/']) {
    await page.route(url => url.origin === baseURL && url.pathname === route, async intercepted => {
      const response = await intercepted.fetch({ maxRedirects: 0 });
      const body = (await response.text()).replace(
        /(<script id="zvenfit-cookie-profile" type="application\/json">)[^<]+/,
        (_, opening) => opening + JSON.stringify(disabled),
      );
      await intercepted.fulfill({ response, body });
    }, { times: 1 });
    await page.goto(route + '?' + campaign);
    const current = await page.evaluate(() => new Promise(resolve => {
      window.__ZVENFIT_COOKIE_CONSENT.subscribe((choice, grant) => resolve({ choice, grant }));
    }));
    expect(current).toEqual({ choice: 'undecided', grant: null });
    await expect(panel(page)).toBeHidden();
    await expect(footerPolicy(page)).toHaveAttribute('href', '/privacy/');
    await expect(page.locator('footer').getByText('Настройки cookie', { exact: true })).toHaveCount(0);
    await assertOptionalStorageUnused(page);
    expect(await choice(page)).toBeNull();
  }
  expect(observed.tracker).toEqual([]);
});

test('E10 keyboard, native links, and responsive form access', async ({ page, context, baseURL }, testInfo) => {
  const observed = await intercept(context, baseURL);
  const mobile = testInfo.project.name === 'mobile-chrome';
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator('p').first()).toHaveText(
    'Разрешите использовать cookie и похожие технологии для статистики посещений и определения источников перехода?',
  );
  await expect(panel(page).getByRole('button')).toHaveText(['Согласен', 'Не согласен']);
  await expect(allow(page)).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(deny(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(deny(page)).toHaveCSS('border-top-style', 'solid');
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await expect(panel(page)).toHaveCSS('position', 'fixed');
  const checkHeaderClearance = async () => {
    const nav = page.locator('.menu_mobile');
    const header = await nav.boundingBox();
    const banner = await panel(page).boundingBox();
    expect(banner.y).toBeGreaterThanOrEqual(header.y + header.height);
  };
  const checkPinnedBanner = async () => {
    const banner = await panel(page).boundingBox();
    const viewport = page.viewportSize();
    expect(viewport.height - banner.y - banner.height).toBeCloseTo(12, 0);
    expect(banner.x).toBeGreaterThanOrEqual(0);
    expect(banner.x + banner.width).toBeLessThanOrEqual(viewport.width);
  };
  const checkUncoveredControl = async control => {
    await control.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await control.click({ trial: true, timeout: 5000 });
    await checkPinnedBanner();
  };
  if (mobile) {
    await checkHeaderClearance();
    await checkPinnedBanner();
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await checkPinnedBanner();
    await checkUncoveredControl(page.getByRole('link', { name: 'Записаться на консультацию' }).first());
    await checkUncoveredControl(page.locator('#wf-form-Form [type="submit"]'));
    await page.goto('/form/');
    await expect(panel(page)).toBeVisible();
    await checkHeaderClearance();
    await checkPinnedBanner();
    await page.setViewportSize({ width: 320, height: 360 });
    await checkUncoveredControl(page.getByLabel('Телефон', { exact: true }));
    await checkUncoveredControl(page.locator('#wf-form-tg-send [type="submit"]'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(panel(page)).toBeVisible();
  }
  const denyBox = await deny(page).boundingBox();
  const allowBox = await allow(page).boundingBox();
  expect([denyBox.width, denyBox.height]).toEqual([allowBox.width, allowBox.height]);
  await testInfo.attach('плашка-' + testInfo.project.name, { body: await page.screenshot(), contentType: 'image/png' });

  if (mobile) {
    await page.setViewportSize({ width: 320, height: 568 });
    await checkPinnedBanner();
    await checkHeaderClearance();
    const largeText = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await expect(panel(page)).toHaveCSS('font-size', '32px');
    const [largerDeny, largerAllow] = await Promise.all([deny(page).boundingBox(), allow(page).boundingBox()]);
    expect([largerDeny.width, largerDeny.height]).toEqual([largerAllow.width, largerAllow.height]);
    expect(largerDeny.y).toBeGreaterThan(largerAllow.y);
    expect(largerDeny.x + largerDeny.width).toBeLessThanOrEqual(320);
    await page.setViewportSize({ width: 320, height: 360 });
    expect(await panel(page).evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    for (const control of [allow(page), deny(page)]) {
      await control.click({ trial: true });
    }
    await largeText.evaluate(style => style.remove());
    await page.setViewportSize({ width: 320, height: 568 });
  }
  await policy(page).click();
  await expect(page).toHaveURL(baseURL + '/privacy/#cookies');
  await expect(page.locator('#cookies a, #cookies button')).toHaveCount(0);
  await page.goBack();
  await policy(page).focus();
  await page.keyboard.press('Tab');
  await expect(allow(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(deny(page)).toBeFocused();
  await expect(deny(page)).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Space');
  await expect(page.locator('main')).toBeFocused();
  await expect(panel(page)).toBeHidden();

  const activations = await page.evaluate(() => {
    const handled = [];
    for (const selector of ['a[href^="tel:"]', 'a[href^="mailto:"]', 'a[href*="wa.me/"]', 'a[href*="vk.com/"]']) {
      const link = document.querySelector(selector);
      link.addEventListener('click', event => {
        handled.push([link.getAttribute('href'), event.defaultPrevented]);
        event.preventDefault();
      }, { once: true });
      link.click();
    }
    return handled;
  });
  expect(activations).toHaveLength(4);
  expect(activations.every(([, prevented]) => !prevented)).toBe(true);
  await openMap(page, observed);

  await (await fillForm(page, 'newsletter')).press('Enter');
  await expect(page.locator('#newsletter-send .success-message')).toBeVisible();
  await page.goto('/form/');
  if (mobile) {
    // The reduced height represents the available viewport with the mobile keyboard.
    await page.setViewportSize({ width: 320, height: 360 });
  }
  await (await fillForm(page, 'lead')).press('Enter');
  await expect(page.locator('#tg-send .success-message')).toBeVisible();
  expect(observed.tracker).toEqual([]);
});

test('E10 open banner leaves both forms and contacts reachable at every required viewport', async ({ page, context, baseURL }, testInfo) => {
  const observed = await intercept(context, baseURL);
  const mobile = testInfo.project.name === 'mobile-chrome';
  const viewports = mobile
    ? [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 320, height: 360 }]
    : [page.viewportSize()];
  const cdp = mobile ? await context.newCDPSession(page) : null;
  async function checkInset(bottom) {
    const bounds = await panel(page).boundingBox();
    expect(page.viewportSize().height - bounds.y - bounds.height).toBeCloseTo(bottom, 0);
  }
  async function click(control) {
    await control.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await control.click({ timeout: 5000 });
  }
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const inset = mobile && viewport.height === 360 ? 28 : 0;
    if (cdp) await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset } });
    await page.goto('/');
    await expect(panel(page)).toBeVisible();
    await checkInset(Math.max(12, inset));
    const link = page.getByRole('link', { name: 'Записаться на консультацию' }).first();
    await link.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await link.click({ trial: true, timeout: 5000 });

    await click(page.locator('#wf-form-Form [name="phone"]'));
    await click(await fillForm(page, 'newsletter'));
    await expect(page.locator('#newsletter-send .success-message')).toBeVisible();
    await expect(panel(page)).toBeVisible();

    for (const protocol of ['tel:', 'mailto:']) {
      const contact = page.locator(`footer a[href^="${protocol}"]`).first();
      await contact.evaluate(anchor => {
        anchor.addEventListener('click', event => {
          anchor.dataset.nativeClick = String(!event.defaultPrevented);
          event.preventDefault();
        }, { once: true });
      });
      await click(contact);
      await expect(contact).toHaveAttribute('data-native-click', 'true');
    }
    await openMap(page, observed);
    if (mobile) {
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight / 3, behavior: 'instant' }));
      const booking = page.locator('.mobile-booking-cta.is-visible');
      await expect(booking).toBeVisible();
      await checkInset(Math.max(12, inset));
      const [button, banner] = await Promise.all([booking.boundingBox(), panel(page).boundingBox()]);
      expect(button.y + button.height).toBeLessThanOrEqual(banner.y);
      await booking.focus();
      await expect(booking).toBeFocused();
      await booking.click();
    } else {
      await click(link);
    }
    await expect(page).toHaveURL(baseURL + '/form/');
    await expect(panel(page)).toBeVisible();
    await checkInset(Math.max(12, inset));
    const lead = page.locator('#wf-form-tg-send');
    for (const name of ['name', 'phone']) {
      await click(lead.locator(`[name="${name}"]`));
    }
    const submit = await fillForm(page, 'lead', click);
    await click(submit);
    await expect(page.locator('#tg-send .success-message')).toBeVisible();
    await expect(panel(page)).toBeVisible();
    expect(await choice(page)).toBeNull();
  }
  expect(observed.api).toHaveLength(viewports.length * 2);
  expect(observed.tracker).toEqual([]);
});

test('E11 legal documents and 404 load without a consent or tracker runtime', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  for (const route of ['/privacy/', '/personal-data-processing/', '/404.html']) {
    await page.goto(route);
    expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT)).toBeUndefined();
    await expect(page.locator('script[src*="analytics.js"],script[src*="cookie-consent.js"]')).toHaveCount(0);
  }
  expect(observed.tracker).toEqual([]);
});

test('E11 upgraded forms bypass a populated HTTP cache of older scripts', async ({ page }) => {
  const legacy = ['/js/utm-attribution.js', '/js/form-client.js'];
  const cacheHeaders = { 'Content-Type': 'text/javascript', 'Cache-Control': 'public, max-age=31536000, immutable' };
  const posts = [];
  let upgraded = false;
  let oldResponses = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const { pathname } = url;
    if (legacy.includes(pathname) && url.search === '?v=playwright') {
      oldResponses += 1;
      response.writeHead(200, cacheHeaders).end('window.cachedLegacyAsset = true;');
    } else if (routeFiles.has(pathname)) {
      const body = upgraded ? withoutAnalytics(fs.readFileSync(path.join(consentTestDistDir, routeFiles.get(pathname)), 'utf8'))
        : '<!doctype html>' + legacy.map(src => '<script src="' + src + '?v=playwright"></script>').join('');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
    } else if (pathname === '/fixture-lead' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      posts.push(JSON.parse(body));
      response.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify(accepted.json));
    } else if (/^\/(js|css)\/[\w.-]+$/.test(pathname) && fs.existsSync(path.join(consentTestDistDir, pathname))) {
      const body = fs.readFileSync(path.join(consentTestDistDir, pathname), 'utf8').replace(apiUrl, '/fixture-lead');
      response.writeHead(200, pathname.endsWith('.css') ? { 'Content-Type': 'text/css' } : cacheHeaders).end(body);
    } else {
      response.writeHead(404).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const route of ['/', '/form/']) {
      await page.goto(origin + route);
      expect(await page.evaluate(() => window.cachedLegacyAsset)).toBe(true);
    }
    expect(oldResponses).toBe(legacy.length);

    upgraded = true;
    for (const [route, kind] of [['/', 'newsletter'], ['/form/', 'lead']]) {
      await page.goto(origin + route + '?' + campaign + '&yclid=synthetic');
      expect(await page.evaluate(() => window.cachedLegacyAsset)).toBeUndefined();
      expect(await page.evaluate(() => window.__ZVENFIT_COOKIE_CONSENT.getGrant())).toBeNull();
      await (await fillForm(page, kind)).press('Enter');
      await expect(page.locator((kind === 'lead' ? '#tg-send' : '#newsletter-send') + ' .success-message')).toBeVisible();
      expect(posts.at(-1)).not.toHaveProperty('utm');
      expect(await page.evaluate(() => [localStorage.getItem('zvenfit_attribution'),
        sessionStorage.getItem('zvenfit_attribution'), document.cookie])).toEqual([null, null, '']);
    }
    expect(posts).toHaveLength(2);
    expect(oldResponses).toBe(legacy.length);
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('E04 remembers a refusal across a reload when the decision key cannot be read or written', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/form/');
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  await page.evaluate(key => {
    for (const method of ['getItem', 'setItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (name, ...values) {
        if (name === key) throw new Error('decision temporarily unavailable');
        return original.call(this, name, ...values);
      };
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, consentKey);
  await deny(page).click();
  const before = observed.tracker.length;
  await page.reload();
  await expect(panel(page)).toBeHidden();
  expect((await choice(page)).choice).toBe('denied');
  expect(await calls(page)).toEqual([]);
  expect(observed.tracker).toHaveLength(before);
});

test('E04 late SDK data is cleared after browser reset and refusal', async ({ page, context, baseURL }) => {
  const sdk = deferred();
  const observed = await intercept(context, baseURL, { sdk, sdkResponse: () => ({
    contentType: 'application/javascript',
    body: "localStorage.setItem('_ym_retryReqs', 'fixture'); document.cookie = '_ym_uid=fixture; Path=/';" +
      'window.sdkExecuted = true; window.ym = () => {};',
  }) });
  await page.goto('/form/');
  await allow(page).click();
  await expect.poll(() => observed.tracker.length).toBe(1);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Storage.clearDataForOrigin', { origin: baseURL, storageTypes: 'cookies,local_storage' });
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await expect(deny(page)).toBeVisible();
  sdk.resolve();
  await page.waitForFunction(() => window.sdkExecuted);
  await deny(page).click();
  expect(await page.evaluate(() => localStorage.getItem('_ym_retryReqs'))).toBeNull();
  expect(await context.cookies()).toEqual([]);
  expect(observed.tracker).toHaveLength(1);
});

test('E04 clears a failed shared cleanup before a later explicit grant starts the SDK', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  await page.goto('/form/');
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toEqual(['init', 'hit']);
  await page.evaluate(() => {
    localStorage.setItem('_ym_retryReqs', 'previous-period');
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (this === localStorage && key === '_ym_retryReqs') throw new Error('temporarily unavailable');
      return remove.call(this, key);
    };
    window.restoreRemoval = () => { Storage.prototype.removeItem = remove; };
  });
  const second = await context.newPage();
  await second.goto('/form/');
  await revealDecision(second);
  // Change the shared decision while the first tab cannot remove the previous queue.
  await second.evaluate(key => {
    const current = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...current, choice: 'denied' }));
  }, consentKey);
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual([123456, 'destruct']);
  await page.evaluate(() => window.restoreRemoval());
  await revealDecision(page);
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).at(-1)?.[1]).toBe('init');
  expect(await page.evaluate(() => localStorage.getItem('_ym_retryReqs'))).toBeNull();
});

test('E07 expired UTM stay empty after a temporary consent read failure', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.clock.install();
  await page.goto('/?' + campaign);
  await allow(page).click();
  if (profile === 'lead-api') expect(await attribution(page)).toMatchObject({ params: campaignObject });
  await page.clock.fastForward(8 * 86400000);
  expect(await attribution(page)).toBeNull();
  const before = await choice(page);
  await page.evaluate(key => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new Error('temporary read failure');
      return read.call(this, name);
    };
    document.dispatchEvent(new Event('visibilitychange'));
    Storage.prototype.getItem = read;
    document.dispatchEvent(new Event('visibilitychange'));
  }, consentKey);
  expect(await choice(page)).toEqual(before);
  expect(await attribution(page)).toBeNull();
  await (await fillForm(page, 'newsletter')).press('Enter');
  await expect(page.locator('#newsletter-send .success-message')).toBeVisible();
  expect(observed.api[0]).not.toHaveProperty('utm');
});

test('E08 a passive tab cannot replace the campaign of a tab giving consent', async ({ page, context, baseURL }) => {
  const observed = await intercept(context, baseURL);
  await page.goto('/form/?' + campaign);
  const other = await context.newPage();
  const chosen = 'utm_source=test&utm_medium=email&utm_campaign=newsletter&utm_content=link';
  await other.goto('/?' + chosen);
  await allow(other).click();
  await expect(panel(page)).toBeHidden();
  await (await fillForm(other, 'newsletter')).press('Enter');
  await expect(other.locator('#newsletter-send .success-message')).toBeVisible();
  if (profile === 'lead-api') {
    const expected = Object.fromEntries(new URLSearchParams(chosen));
    expect((await attribution(page)).params).toEqual(expected);
    expect(observed.api[0].utm).toEqual(expected);
  } else {
    expect(observed.api[0]).not.toHaveProperty('utm');
  }
});

test('E10 keyboard users can see each active contact option with the banner present', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL);
  for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/form/');
    await expect(panel(page)).toBeVisible();
    const combo = page.getByRole('combobox');
    await combo.focus();
    for (const name of ['Позвонить', 'Написать в WhatsApp', 'Написать в Макс', 'Написать в Telegram']) {
      await page.keyboard.press('ArrowDown');
      const option = page.getByRole('option', { name, exact: true });
      await expect(option).toHaveClass(/active/);
      expect(await option.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
    }
  }
});

test('E03 hiding the banner does not count as a scroll-depth crossing', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await intercept(context, baseURL);
  await page.goto('/');
  const initial = await page.evaluate(() => {
    const height = document.documentElement.scrollHeight;
    window.scrollTo({ top: height / 2 - window.innerHeight - 8, behavior: 'instant' });
    return window.scrollY;
  });
  await allow(page).click();
  await expect.poll(async () => (await calls(page)).map(call => call[1])).toContain('hit');
  expect(await page.evaluate(y => window.scrollY === y &&
    (window.scrollY + window.innerHeight) / document.documentElement.scrollHeight > 0.5, initial)).toBe(true);
  await page.evaluate(() => window.scrollBy({ top: 6, behavior: 'instant' }));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect((await calls(page)).filter(call => call[2] === 'scroll_depth')).toEqual([]);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight * 0.7, behavior: 'instant' }));
  await expect.poll(async () => (await calls(page)).filter(call => call[2] === 'scroll_depth')).toHaveLength(1);
});
