(function () {
  'use strict';
  const profile = JSON.parse(document.getElementById('zvenfit-cookie-profile')?.textContent ?? null);
  if (!profile) {
    return;
  }
  const { version, ttlDays, counterId, utmTarget, metrikaStorageKeys, metrikaCookies } = profile;
  const SHARED = 'localStorage';
  const TAB = 'sessionStorage';
  const key = 'zvenfit_estetika_consent';
  const refusalKey = key + '_refusal';
  const probeKey = key + '_probe_' + Math.random().toString(36).slice(2);
  const day = 86400000;
  const ttl = ttlDays * day;
  const enabled = version && (counterId || utmTarget === 'lead-api');
  const listeners = new Set();
  let choice = 'undecided';
  let grant = null;
  let period = null;
  let timer, pendingRefusal, acceptedAt, suspended, storageFailed, ending;
  let localDirty = null, sharedDirty = true, legacyDirty = true;
  let panel, main, status;

  const keys = ['zvenfit_attribution', 'zvenfit_attr', 'zvenfit_estetika_attribution_v2', ...metrikaStorageKeys];
  const cookies = [{ name: 'zvenfit_attr', path: '/' }, ...metrikaCookies];

  function erase(storage, key) {
    try {
      window[storage].removeItem(key);
      return true;
    } catch { return false; }
  }

  function wipe(storage, legacy) {
    return (legacy ? keys.slice(0, 2) : keys).map(key => erase(storage, key)).every(Boolean);
  }

  function wipeShared(legacy) {
    let removed = wipe(SHARED, legacy);
    for (const { name, path, domain } of legacy ? cookies.slice(0, 1) : cookies) {
      try { document.cookie = name + '=; Max-Age=0; Path=' + path + (domain ? '; Domain=' + domain : ''); } catch { removed = false; }
    }
    return removed;
  }

  function cleanShared(saved = safeRecord()) {
    if (saved === undefined) { return; }
    const legacy = saved?.choice === 'granted';
    if (!legacy || legacyDirty) { legacyDirty = !wipeShared(legacy); }
    sharedDirty = legacy || legacyDirty;
  }

  function decode(raw) {
    try { return JSON.parse(raw); } catch { return null; }
  }

  function readRecord() {
    const raw = localStorage.getItem(key);
    const record = decode(raw);
    const { choice, decidedAt, expiresAt } = record || {};
    const now = Date.now();
    const lifetime = expiresAt - decidedAt;
    const valid = typeof record?.version === 'string' && record.version.trim() && Object.keys(record).length === 4 &&
      (choice === 'granted' || choice === 'denied') &&
      Number.isSafeInteger(decidedAt) && decidedAt > 0 && decidedAt <= now &&
      Number.isSafeInteger(expiresAt) && lifetime > 0 &&
      (record.version === version ? lifetime === ttl : lifetime % day === 0);
    if (valid && expiresAt <= now && localStorage.getItem(key) === raw) {
      erase(SHARED, key);
    }
    return valid && expiresAt > now ? record : null;
  }

  function safeRecord() {
    try { return readRecord(); } catch { return undefined; }
  }

  function verifyWritable() {
    try {
      persist(probeKey, '1');
    } finally {
      localStorage.removeItem(probeKey);
    }
    if (localStorage.getItem(probeKey) !== null) {
      throw new Error();
    }
  }

  function notify(listener) {
    try { listener(choice, grant, grant?.decidedAt === acceptedAt); } catch { /* Continue notifying. */ }
  }

  function show() {
    const failed = storageFailed || localDirty;
    const hide = choice !== 'undecided' && !failed;
    if (panel.hidden !== hide) {
      panel.hidden = hide;
    }
    const message = failed ? 'Не удалось сохранить выбор. Аналитика выключена.' : '';
    if (status.textContent !== message) {
      status.textContent = message;
    }
  }

  function publish(nextChoice, nextGrant) {
    const changed = nextChoice !== choice || nextGrant !== grant;
    choice = nextChoice;
    grant = nextGrant;
    if (enabled) { show(); }
    if (changed) { listeners.forEach(notify); }
  }

  function persist(key, raw) {
    localStorage.setItem(key, raw);
    if (localStorage.getItem(key) !== raw) {
      throw new Error();
    }
  }

  function endPeriod(next) {
    ending = localDirty = true;
    period = null;
    publish(next, null);
    ending = false;
  }

  function refresh(checkWritable = false, revokedAt) {
    if (!panel || suspended || ending) { return null; }
    let record;
    if (!storageFailed || checkWritable) {
      try {
        record = readRecord();
        const fallback = localStorage.getItem(refusalKey);
        pendingRefusal ||= decode(fallback);
        if (pendingRefusal?.choice === 'denied' && pendingRefusal.expiresAt > Date.now() &&
            (!record || record.version === pendingRefusal.version && record.decidedAt <= pendingRefusal.decidedAt)) {
          persist(key, JSON.stringify(pendingRefusal));
          record = readRecord();
          sharedDirty = true;
        }
        if (fallback) { erase(SHARED, refusalKey); }
        pendingRefusal = null;
        if (record?.version === version && record.choice === 'granted' &&
            (checkWritable || period?.decidedAt !== record.decidedAt)) {
          verifyWritable();
          record = readRecord();
        }
        storageFailed = false;
      } catch {
        storageFailed = true;
      }
    }

    const next = enabled && !storageFailed && record?.version === version ? record.choice : 'undecided';
    const granted = next === 'granted';
    if (period && (!granted || revokedAt === period.decidedAt || period.decidedAt !== record.decidedAt)) {
      endPeriod(granted ? 'undecided' : next);
    }
    localDirty ??= !granted || !wipe(TAB, true);
    localDirty &&= !wipe(TAB);
    sharedDirty ||= storageFailed || record?.choice === 'granted';
    if (sharedDirty) {
      cleanShared(record?.choice === 'granted' ? record : undefined);
    }
    if (granted && !localDirty) {
      period ||= Object.freeze({ decidedAt: record.decidedAt });
    }
    if (record !== undefined) {
      clearTimeout(timer);
      if (record) {
        timer = setTimeout(() => refresh(true), Math.min(2 ** 31 - 1, record.expiresAt - Date.now()));
      }
    }
    publish(granted && !period ? 'undecided' : next, period);
    return grant;
  }

  function restoreFocus(event) {
    if (!event.detail || panel.contains(document.activeElement)) {
      main.focus({ preventScroll: true });
    }
  }

  function decide(next, event) {
    const current = safeRecord();
    if (next === 'denied') { sharedDirty = true; }
    if (current?.version === version && current.choice === next) {
      refresh(true);
      if (choice === next && !localDirty) { restoreFocus(event); }
      return;
    }
    const decidedAt = Date.now();
    const record = { version, choice: next, decidedAt, expiresAt: decidedAt + ttl };

    if (next === 'denied') {
      pendingRefusal = record;
      endPeriod('denied');
    }
    try {
      if (next === 'granted' && (current === undefined ||
          JSON.stringify(safeRecord()) !== JSON.stringify(current) || !wipeShared(false))) {
        throw new Error();
      }
      persist(key, JSON.stringify(record));
      acceptedAt = next === 'granted' ? decidedAt : undefined;
      pendingRefusal = null;
      erase(SHARED, refusalKey);
      storageFailed = false;
      refresh();
      if (!storageFailed && !localDirty) { restoreFocus(event); }
    } catch {
      storageFailed = true;
      if (period) {
        endPeriod('undecided');
      }
      if (pendingRefusal) {
        const saved = safeRecord();
        if (saved === undefined) {
          try { persist(refusalKey, JSON.stringify(pendingRefusal)); } catch { /* Retry in this document. */ }
        } else if (saved?.choice === 'granted' && saved.version === version && saved.decidedAt <= decidedAt) {
          erase(SHARED, key);
        }
      }
      refresh();
    }
  }

  function bindPanel() {
    main = document.querySelector('main');
    status = panel.querySelector('[data-cookie-choice]');
    main.tabIndex = -1;
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--cookie-consent-space', panel.offsetHeight + 'px');
    }).observe(panel);
    for (const button of panel.querySelectorAll('[data-cookie-decision]')) {
      button.addEventListener('click', event => decide(button.dataset.cookieDecision, event));
    }
  }

  function start() {
    panel = document.getElementById('cookie-consent');
    if (!panel) { return; }
    if (enabled) { bindPanel(); }
    addEventListener('storage', event => {
      if (event.key !== key && event.key !== refusalKey && event.key !== null) {
        return;
      }
      const previous = decode(event.oldValue);
      const oldGrant = previous?.choice === 'granted' && decode(event.newValue)?.choice !== 'granted';
      refresh(true, event.key === null ? period?.decidedAt : oldGrant ? previous.decidedAt : undefined);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { refresh(true); }
    });
    addEventListener('pagehide', event => {
      if (event.persisted) {
        suspended = true;
        publish(choice, null);
      }
    });
    addEventListener('pageshow', () => {
      suspended = false;
      refresh(true);
    });
    refresh(true);
    if (choice === 'undecided') { listeners.forEach(notify); }
  }

  window.__ZVENFIT_COOKIE_CONSENT = Object.freeze({
    getGrant: () => refresh(),
    cleanInactive() {
      if (!refresh()) {
        localDirty = sharedDirty = true;
        refresh();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      if (panel) { notify(listener); }
    },
  });
  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
