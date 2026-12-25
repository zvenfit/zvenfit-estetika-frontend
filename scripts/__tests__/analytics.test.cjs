'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../../public/js/analytics.js'), 'utf8').replace(/^import .*;\n/, '');
const runtimeGoals = Object.fromEntries([
  'lead_form_click', 'contact_click', 'map_open', 'app_download_click', 'engagement_30s', 'scroll_depth',
].map(name => [name, name]));
runtimeGoals.form_submitted = { lead: 'lead_submitted', newsletter: 'newsletter_subscribed' };

async function mount({ permitted = true, load = true, withController = true, goals = runtimeGoals } = {}) {
  const handlers = new Map();
  const timers = [];
  const commands = [];
  const scripts = [];
  let listener;
  let grant;
  const add = (type, fn) => {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
  };
  const remove = (type, fn) => handlers.get(type)?.delete(fn);
  const profile = { counterId: 123456, utmTarget: 'off', goals };
  const document = {
    documentElement: { scrollHeight: 2000 },
    body: { scrollHeight: 2000 },
    createElement: () => ({}),
    head: { append: script => scripts.push(script) },
    addEventListener: add,
    removeEventListener: remove,
  };
  const origin = 'https://estetika.zvenfit.ru';
  const window = {
    location: { href: origin + '/?phone=secret#secret', origin, pathname: '/' },
    scrollY: 0,
    innerHeight: 800,
    addEventListener: add,
    removeEventListener: remove,
  };
  const setGrant = next => {
    grant = next;
    listener?.(grant ? 'granted' : 'denied', grant);
  };
  if (withController) {
    window.__ZVENFIT_COOKIE_CONSENT = {
      getGrant: () => grant,
      cleanInactive() {},
      subscribe(fn) { listener = fn; },
    };
  }
  const context = vm.createContext({
    window,
    document,
    URL,
    URLSearchParams,
    consent: window.__ZVENFIT_COOKIE_CONSENT,
    profile,
    readCampaign: () => null,
    setTimeout(fn, ms) {
      const timer = { fn, ms, active: true };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      if (timer) timer.active = false;
    },
  });
  function again() {
    vm.runInContext(`{${source}}`, context);
  }
  again();
  if (permitted) setGrant(Object.freeze({ decidedAt: 1 }));
  async function loadSdk() {
    window.ym = (...command) => commands.push(JSON.parse(JSON.stringify(command)));
    scripts[0].onload?.();
    await Promise.resolve();
  }
  if (load && scripts.length) await loadSdk();

  const emit = (type, event = {}) => [...(handlers.get(type) || [])].forEach(fn => fn({ type, ...event }));
  const app = {
    window, timers, commands, scripts, setGrant, loadSdk, emit, again, handlers,
    runTimers(ms) {
      for (const timer of [...timers]) {
        if (timer.ms === ms && timer.active) {
          timer.active = false;
          timer.fn();
        }
      }
    },
    track: window.__ZVENFIT_ANALYTICS.track,
    events: () => commands.filter(([, name]) => name === 'reachGoal').map(([, , goal, params]) => ({ event: goal, ...params })),
    activate(href, options = {}) {
      const link = {
        getAttribute: name => (name === 'href' ? href : options.target || null),
        hasAttribute: name => name === 'download' && options.download,
        closest: () => options.ignored || options.disabled || null,
      };
      let prevented = false;
      emit(options.type || 'click', {
        button: options.button ?? 0,
        cancelable: true,
        ctrlKey: options.ctrlKey,
        metaKey: options.metaKey,
        altKey: options.altKey,
        shiftKey: options.shiftKey,
        defaultPrevented: options.cancelled || false,
        target: { closest: () => link },
        preventDefault() { prevented = true; },
        stopPropagation() { throw new Error('analytics must not stop propagation'); },
      });
      return prevented;
    },
  };
  return app;
}

test('E07 sends only approved goals and documented parameter values', async () => {
  const app = await mount();
  assert.equal(app.track('form_submitted', { form_type: 'lead', phone: 'secret', url: 'secret' }), true);
  assert.equal(app.track('form_submitted', { form_type: 'newsletter' }), true);
  assert.equal(app.track('unknown', { form_type: 'lead' }), false);
  assert.equal(app.track('__proto__'), false);
  assert.equal(app.track(new String('form_submitted'), { form_type: 'lead' }), false);
  assert.equal(app.track('contact_click', { contact_method: 'secret' }), false);
  assert.equal(app.track('form_submitted', null), false);
  assert.equal(app.track('form_submit_attempt', { form_type: 'lead' }), false);
  assert.deepEqual(app.events(), [
    { event: 'lead_submitted', form_type: 'lead' },
    { event: 'newsletter_subscribed', form_type: 'newsletter' },
  ]);
});

test('E07 sends the same enumerated property value that it validated', async () => {
  const app = await mount();
  let reads = 0;
  const params = { get contact_method() { return ++reads === 1 ? 'phone' : 'synthetic-unapproved'; } };
  assert.equal(app.track('contact_click', params), true);
  assert.equal(reads, 1);
  assert.deepEqual(app.events(), [{ event: 'contact_click', contact_method: 'phone' }]);
});

test('E01 a missing controller fails closed and preserves native navigation', async () => {
  const app = await mount({ withController: false });
  assert.equal(app.activate('/form/'), false);
  assert.equal(app.track('engagement_30s'), false);
  assert.equal(app.scripts.length, 0);
  assert.deepEqual(app.commands, []);
});

for (const [href, event, params] of [
  ['/forma-dlya-zayavki/?utm_source=secret', 'lead_form_click', { form_type: 'lead' }],
  ['/form/#contact', 'lead_form_click', { form_type: 'lead' }],
  ['tel:+79990000000', 'contact_click', { contact_method: 'phone' }],
  ['mailto:test@example.invalid?body=secret', 'contact_click', { contact_method: 'email' }],
  ['https://t.me/zvenfit', 'contact_click', { contact_method: 'telegram' }],
  ['https://wa.me/123', 'contact_click', { contact_method: 'whatsapp' }],
  ['https://max.ru/example', 'contact_click', { contact_method: 'max' }],
  ['https://vk.com/zvenfit', 'contact_click', { contact_method: 'vk' }],
  ['https://yandex.kz/maps/-/abc?ll=secret', 'map_open', { map_provider: 'yandex' }],
  ['https://maps.app.goo.gl/example', 'map_open', { map_provider: 'google' }],
  ['https://go.2gis.com/example', 'map_open', { map_provider: '2gis' }],
  ['https://apps.apple.com/ru/app/id6748636800', 'app_download_click', { app_platform: 'app_store' }],
  ['https://www.rustore.ru/catalog/app/io.fitbase.zvenfit', 'app_download_click', { app_platform: 'rustore' }],
  [
    'https://mobile.fitbase.io/public/android-build/zvenfit/app-release.apk',
    'app_download_click',
    { app_platform: 'android_apk' },
  ],
]) {
  test('link intent: ' + href.split('?')[0], async () => {
    const app = await mount();
    app.activate(href);
    assert.deepEqual(app.events(), [{ event, ...params }]);
  });
}

test('unrelated, lookalike, placeholder, disabled, ignored and cancelled links are not goals', async () => {
  const app = await mount();
  for (const href of [
    '#',
    '#contact',
    '',
    'javascript:void(0)',
    'https://vk.com.evil.test/a',
    'https://example.invalid/form/',
    'https://yandex.ru/mapstuff',
    'https://www.rustore.ru/',
    '/privacy/',
    'https://apps.apple.com/ru/app/id123',
  ])
    app.activate(href);
  for (const option of [{ ignored: true }, { disabled: true }, { cancelled: true }]) {
    app.activate('mailto:test@example.invalid', option);
  }
  assert.deepEqual(app.events(), []);
});

test('keyboard click and middle click each count once; right click does not count', async () => {
  const app = await mount();
  app.activate('tel:1');
  app.activate('tel:1', { button: 1 });
  app.activate('tel:1', { type: 'auxclick', button: 1 });
  app.activate('tel:1', { type: 'auxclick', button: 2 });
  assert.equal(app.events().length, 2);
});


test('E03 one SDK, restricted init, one manual hit, and no pre-ready event replay', async () => {
  const app = await mount({ permitted: false, load: false });
  assert.equal(app.track('engagement_30s'), false);
  assert.equal(app.timers.length, 0);
  const first = Object.freeze({ decidedAt: 1 });
  app.setGrant(first);
  app.again();
  assert.equal(app.scripts.length, 1);
  assert.equal(app.scripts[0].src, 'https://mc.yandex.ru/metrika/tag.js');
  assert.equal(app.scripts[0].referrerPolicy, 'no-referrer');
  assert.equal(app.track('engagement_30s'), false);
  await app.loadSdk();
  assert.deepEqual(app.commands, [
    [123456, 'init', {
      defer: true, webvisor: false, clickmap: false, trackLinks: false,
      accurateTrackBounce: false, trackHash: false, sendTitle: false,
    }],
    [123456, 'hit', '/', { referer: '' }],
  ]);
  app.runTimers(30000);
  app.setGrant(null);
  app.setGrant(first);
  await Promise.resolve();
  assert.equal(app.scripts.length, 1);
  assert.equal(app.commands.filter(([, command]) => command === 'hit').length, 1);
  assert.equal(app.events().filter(event => event.event === 'engagement_30s').length, 1);
});

test('E03 a fresh scroll crossing is required after consent', async () => {
  const app = await mount({ permitted: false, load: false });
  app.window.scrollY = 1000;
  app.emit('scroll');
  app.setGrant(Object.freeze({ decidedAt: 1 }));
  await app.loadSdk();
  app.window.scrollY = 1100;
  app.emit('scroll');
  assert.deepEqual(app.events(), []);
  app.window.scrollY = 150;
  app.emit('scroll');
  app.window.scrollY = 200;
  app.emit('scroll');
  app.window.scrollY = 300;
  app.emit('scroll');
  assert.deepEqual(app.events(), [{ event: 'scroll_depth', scroll_percent: 50 }]);
});

test('E04/E05 revocation disables immediately, rejects the stale load and tears down a live counter', async () => {
  const app = await mount({ load: false });
  app.setGrant(null);
  await app.loadSdk();
  assert.deepEqual(app.commands, []);
  assert.equal(app.window.disableYaCounter123456, true);
  assert.equal(app.handlers.get('scroll').size, 0);
  app.setGrant(Object.freeze({ decidedAt: 2 }));
  await Promise.resolve();
  assert.equal(app.window.disableYaCounter123456, false);
  assert.equal(app.activate('/form/'), false);
  app.setGrant(null);
  assert.equal(app.window.disableYaCounter123456, true);
  assert.equal(app.track('engagement_30s'), false);
  assert.deepEqual(app.commands.at(-1), [123456, 'destruct']);
});

test('E08 replacement of a grant by another tab stops the old counter before reactivation', async () => {
  const app = await mount();
  app.setGrant(Object.freeze({ decidedAt: 2 }));
  await Promise.resolve();
  assert.deepEqual(app.commands.map(([, method]) => method), ['init', 'hit', 'destruct', 'init']);
  assert.equal(app.timers.filter(timer => timer.active && timer.ms === 30000).length, 1);
});

test('E05 a timed-out SDK does not activate or reload on renewed consent', async () => {
  const app = await mount({ load: false });
  app.runTimers(5000);
  await app.loadSdk();
  app.setGrant(null);
  app.setGrant(Object.freeze({ decidedAt: 2 }));
  await Promise.resolve();
  assert.equal(app.scripts.length, 1);
  assert.deepEqual(app.commands, []);
  assert.equal(app.activate('/form/'), false);
});
