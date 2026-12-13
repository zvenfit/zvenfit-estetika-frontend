(function () {
  'use strict';
  const profile = JSON.parse(document.getElementById('zvenfit-cookie-profile')?.textContent ?? null);
  if (!profile) {
    return;
  }
  const { version, ttlDays, counterId, utmTarget, metrikaStorageKeys, metrikaCookies } = profile;
  const key = 'zvenfit_estetika_consent';
  const probeKey = key + '_probe_' + Math.random().toString(36).slice(2);
  const day = 86400000;
  const ttl = ttlDays * day;
  const enabled = version && (counterId || utmTarget === 'lead-api');
  const listeners = new Set();
  let choice = 'undecided';
  let grant = null;
  let period = null;
  let timer, pendingRefusal, started, suspended, storageFailed, ending;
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
    let removed = true;
    for (const key of legacy ? keys.slice(0, 2) : keys) {
      removed = erase(storage, key) && removed;
    }
    return removed;
  }

  function cleanShared(saved = safeRecord()) {
    const legacy = saved?.choice === 'granted';
    if (saved === undefined || legacy && !legacyDirty) {
      return;
    }
    let removed = wipe('localStorage', legacy);
    for (const { name, path, domain } of legacy ? cookies.slice(0, 1) : cookies) {
      try { document.cookie = name + '=; Max-Age=0; Path=' + path + (domain ? '; Domain=' + domain : ''); } catch { removed = false; }
    }
    legacyDirty = !removed;
    sharedDirty = legacy || legacyDirty;
  }

  function decode(raw) {
    try { return JSON.parse(raw); } catch { return null; }
  }

  function readRecord() {
    const record = decode(localStorage.getItem(key));
    const { choice, decidedAt, expiresAt } = record || {};
    const now = Date.now();
    const lifetime = expiresAt - decidedAt;
    return typeof record?.version === 'string' && record.version.trim() && Object.keys(record).length === 4 &&
      (choice === 'granted' || choice === 'denied') &&
      Number.isSafeInteger(decidedAt) && decidedAt > 0 && decidedAt <= now &&
      Number.isSafeInteger(expiresAt) && expiresAt > now &&
      (record.version === version ? lifetime === ttl : lifetime % day === 0) ? record : null;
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
    try { listener(choice, grant); } catch { /* Continue notifying. */ }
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
    if (nextChoice !== choice || nextGrant !== grant) {
      choice = nextChoice;
      grant = nextGrant;
      listeners.forEach(notify);
    }
    if (enabled) {
      show();
    }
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
    if (!started || suspended || ending) {
      return null;
    }
    let record;
    if (!storageFailed || checkWritable) {
      try {
        record = readRecord();
        if (pendingRefusal && (!record || record.version === version && record.decidedAt <= pendingRefusal.decidedAt)) {
          persist(key, JSON.stringify(pendingRefusal));
          record = readRecord();
          sharedDirty = true;
        }
        pendingRefusal = null;
        if (record?.version === version && record.choice === 'granted' && (checkWritable || period?.decidedAt !== record.decidedAt)) {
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
    localDirty ??= !granted || !wipe('sessionStorage', true);
    if (localDirty) {
      localDirty = !wipe('sessionStorage');
    }
    sharedDirty ||= storageFailed || record?.choice === 'granted';
    if (sharedDirty) {
      cleanShared(record?.choice === 'granted' ? record : undefined);
    }
    if (granted && !localDirty) {
      period ||= Object.freeze({ decidedAt: record.decidedAt });
    }
    if (record !== undefined) {
      clearTimeout(timer);
      const remaining = record?.expiresAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(() => refresh(true), Math.min(2 ** 31 - 1, remaining));
      }
    }
    publish(granted && !period ? 'undecided' : next, period);
    return grant;
  }

  function close(event) {
    if (event?.detail === 0 || panel.contains(document.activeElement)) {
      main.focus({ preventScroll: true });
    }
    show();
  }

  function decide(next, event) {
    const current = !storageFailed && safeRecord();
    if (current?.version === version && current.choice === next) {
      refresh();
      if (choice === next) {
        return close(event);
      }
    }
    const decidedAt = Date.now();
    const record = { version, choice: next, decidedAt, expiresAt: decidedAt + ttl };

    if (next === 'denied') {
      pendingRefusal = record;
      endPeriod('denied');
    }
    try {
      persist(key, JSON.stringify(record));
      pendingRefusal = null;
      storageFailed = false;
      refresh();
      if (!storageFailed && !localDirty) {
        close(event);
      }
    } catch {
      storageFailed = true;
      if (period) {
        endPeriod('undecided');
      }
      if (localDirty) {
        localDirty = !wipe('sessionStorage');
      }
      const saved = safeRecord();
      if (saved?.choice === 'granted' && saved.version === version && saved.decidedAt <= decidedAt) {
        erase('localStorage', key);
      }
      if (pendingRefusal) {
        sharedDirty = true;
        cleanShared();
      }
      show();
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
    if (!panel) {
      return;
    }
    if (enabled) {
      bindPanel();
    }
    addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) {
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
    started = true;
    refresh(true);
    if (choice === 'undecided') {
      listeners.forEach(notify);
    }
  }

  window.__ZVENFIT_COOKIE_CONSENT = Object.freeze({
    getGrant: () => refresh(),
    subscribe(listener) {
      listeners.add(listener);
      if (started) {
        notify(listener);
      }
      return () => listeners.delete(listener);
    },
  });
  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
