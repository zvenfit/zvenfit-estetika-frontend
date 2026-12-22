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

  // Let the visible inset scroll away without moving the footer.
  function releaseSpace() {
    const { body } = document;
    const inset = parseFloat(getComputedStyle(body).paddingBottom);
    const below = document.documentElement.scrollHeight - innerHeight - scrollY;
    const gap = inset - Math.max(0, Math.round(below));
    body.style.paddingBottom = gap > 0 ? gap + 'px' : '';
    if (gap > 0) {
      addEventListener('scroll', releaseSpace, { once: true });
    }
  }

  function hide() {
    releaseSpace();
    notice.hidden = true;
    resize?.disconnect();
  }

  notice.querySelector('[data-cookie-dismiss]').addEventListener('click', () => {
    hide();
    try {
      localStorage.setItem(key, '1');
    } catch {
      // Storage unavailable.
    }
  });
  addEventListener('storage', event => {
    if (event.key === key && event.newValue === '1') {
      hide();
    }
  });
  addEventListener('pageshow', event => {
    if (event.persisted && dismissed()) {
      hide();
    }
  });

  notice.hidden = false;
  resize?.observe(notice);
}());
