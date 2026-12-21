(function () {
  'use strict';

  const notice = document.querySelector('[data-cookie-consent]');
  const key = 'zvenfit_cookie_notice_v1';

  function dismissed() {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  if (!notice || dismissed()) {
    return;
  }

  const resize = window.ResizeObserver && new ResizeObserver(() => {
    document.documentElement.style.setProperty('--cookie-height', notice.offsetHeight + 'px');
  });

  function hide() {
    notice.hidden = true;
    resize?.disconnect();
  }

  notice.querySelector('[data-cookie-dismiss]').addEventListener('click', () => {
    hide();
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The notice stays closed on this page when storage is unavailable.
    }
  });
  window.addEventListener('storage', event => {
    if (event.key === key && event.newValue === '1') {
      hide();
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && dismissed()) {
      hide();
    }
  });

  notice.hidden = false;
  resize?.observe(notice);
}());
