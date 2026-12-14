import { consent, profile, readCampaign } from '/js/utm-attribution.js';

const counterId = profile?.counterId;
const disableFlag = 'disableYaCounter' + counterId;
const page = window.location.pathname;
let active, sdk, counter, engagementTimer;
let hitSent, engagementSent, scrollSent, previousDepth, previousScrollY;
const schemas = {
  form_submit_attempt: { form_type: ['lead', 'newsletter'] },
  form_submitted: { form_type: ['lead', 'newsletter'] },
  lead_form_click: { form_type: ['lead'] },
  contact_click: { contact_method: ['phone', 'email', 'telegram', 'whatsapp', 'max', 'vk'] },
  map_open: { map_provider: ['yandex', 'google', '2gis'] },
  app_download_click: { app_platform: ['app_store', 'rustore', 'android_apk'] },
  schedule_loaded: {},
  schedule_event_open: {},
  engagement_30s: {},
  scroll_depth: { scroll_percent: [50] },
};

function track(event, parameters = {}) {
  try {
    const grant = active?.grant;
    if (!counter || grant !== consent.getGrant() ||
      typeof event !== 'string' || !Object.hasOwn(schemas, event) || !Object.hasOwn(profile.goals, event)) {
      return false;
    }
    const payload = {};
    for (const [key, values] of Object.entries(schemas[event])) {
      const value = parameters[key];
      if (!values.includes(value)) {
        return false;
      }
      payload[key] = value;
    }
    if (consent.getGrant() !== grant) {
      return false;
    }
    const goal = profile.goals[event];
    counter(counterId, 'reachGoal', typeof goal === 'string' ? goal : goal[payload.form_type], payload);
    return true;
  } catch {
    return false;
  }
}

function linkEvent(link) {
  const href = link.getAttribute('href');
  if (!href || href.startsWith('#')) {
    return;
  }
  let url;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return;
  }
  if (url.protocol === 'tel:' || url.protocol === 'mailto:') {
    return ['contact_click', { contact_method: url.protocol === 'tel:' ? 'phone' : 'email' }];
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (url.origin === window.location.origin && ['/form', '/forma-dlya-zayavki'].includes(pathname)) {
    return ['lead_form_click', { form_type: 'lead' }];
  }
  const contacts = {
    't.me': 'telegram',
    'telegram.me': 'telegram',
    'wa.me': 'whatsapp',
    'api.whatsapp.com': 'whatsapp',
    'whatsapp.com': 'whatsapp',
    'max.ru': 'max',
    'vk.com': 'vk',
  };
  if (Object.hasOwn(contacts, host)) {
    return ['contact_click', { contact_method: contacts[host] }];
  }
  const mapPath = pathname === '/maps' || pathname.startsWith('/maps/');
  if (mapPath && ['yandex.ru', 'yandex.com', 'yandex.kz'].includes(host)) {
    return ['map_open', { map_provider: 'yandex' }];
  }
  if (
    host === 'maps.app.goo.gl' ||
    host === 'maps.google.com' ||
    (mapPath && ['google.com', 'google.ru'].includes(host))
  ) {
    return ['map_open', { map_provider: 'google' }];
  }
  if (['2gis.ru', 'go.2gis.com'].includes(host)) {
    return ['map_open', { map_provider: '2gis' }];
  }
  if (host === 'apps.apple.com' && /\/id6748636800$/.test(pathname)) {
    return ['app_download_click', { app_platform: 'app_store' }];
  }
  if (host === 'rustore.ru' && pathname === '/catalog/app/io.fitbase.zvenfit') {
    return ['app_download_click', { app_platform: 'rustore' }];
  }
  if (host === 'mobile.fitbase.io' && pathname === '/public/android-build/zvenfit/app-release.apk') {
    return ['app_download_click', { app_platform: 'android_apk' }];
  }
}

function onLinkActivation(event) {
  if (event.defaultPrevented || (event.type === 'auxclick' ? event.button !== 1 : event.button !== 0)) {
    return;
  }
  const link = event.target?.closest?.('a[href]');
  if (!link || link.closest('[data-analytics-ignore], [aria-disabled="true"]')) {
    return;
  }
  const descriptor = linkEvent(link);
  if (descriptor) {
    track(...descriptor);
  }
}

function atDepth() {
  const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  return height > 0 && (window.scrollY + window.innerHeight) / height >= 0.5;
}

function onScroll() {
  const reached = atDepth();
  if (!scrollSent && reached && !previousDepth && window.scrollY > previousScrollY) {
    scrollSent = track('scroll_depth', { scroll_percent: 50 });
  }
  previousDepth = reached;
  previousScrollY = window.scrollY;
}

function loadSdk() {
  sdk ||= new Promise(resolve => {
    const script = document.createElement('script');
    script.src = 'https://mc.yandex.ru/metrika/tag.js';
    script.referrerPolicy = 'no-referrer';
    const deadline = Date.now() + 5000;
    const timer = setTimeout(() => resolve(null), 5000);
    function finish(transport) {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      resolve(transport);
    }
    script.onload = () => {
      consent.cleanInactive();
      finish(Date.now() <= deadline && typeof window.ym === 'function' ? window.ym : null);
    };
    script.onerror = () => finish(null);
    document.head.append(script);
  });
  return sdk;
}

function watchLinks(method) {
  for (const type of ['click', 'auxclick']) {
    document[method](type, onLinkActivation, true);
  }
}

function stop() {
  active = null;
  window[disableFlag] = true;
  clearTimeout(engagementTimer);
  watchLinks('removeEventListener');
  window.removeEventListener('scroll', onScroll);
  const transport = counter;
  counter = null;
  try { transport?.(counterId, 'destruct'); } catch { /* Already disabled. */ }
}

function onConsent(_choice, grant) {
  if (active) {
    stop();
  }
  if (!grant) {
    return;
  }
  const attempt = { grant };
  active = attempt;
  watchLinks('addEventListener');
  if (page === '/') {
    if (!engagementSent) {
      engagementTimer = setTimeout(() => { engagementSent = track('engagement_30s'); }, 30000);
    }
    if (!scrollSent) {
      previousDepth = atDepth();
      previousScrollY = window.scrollY;
      window.addEventListener('scroll', onScroll, { passive: true });
    }
  }

  loadSdk().then(transport => {
    if (active !== attempt || consent.getGrant() !== grant || !transport) {
      return;
    }
    try {
      window[disableFlag] = false;
      counter = transport;
      counter(counterId, 'init', {
        defer: true,
        webvisor: false,
        clickmap: false,
        trackLinks: false,
        accurateTrackBounce: false,
        trackHash: false,
        sendTitle: false,
      });
      if (!hitSent && active === attempt && consent.getGrant() === grant) {
        const utm = profile.utmTarget === 'metrika' && readCampaign(grant);
        const view = utm ? page + '?' + new URLSearchParams(utm).toString() : page;
        counter(counterId, 'hit', view, { referer: '' });
        hitSent = true;
      }
    } catch {
      stop();
    }
  }, () => {
    if (active === attempt) {
      stop();
    }
  });
}

if (!window.__ZVENFIT_ANALYTICS) {
  window.__ZVENFIT_ANALYTICS = Object.freeze({ track });
  if (consent && counterId && ['/', '/form/'].includes(page)) {
    window[disableFlag] = true;
    consent.subscribe(onConsent);
  }
}
