(function () {
  'use strict';

  const notice = document.querySelector('[data-cookie-consent]');
  const key = 'zvenfit_cookie_notice_v1';
  const formPauseMs = 10_000;

  function accepted() {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  if (!notice || accepted()) {
    return;
  }

  const form = document.querySelector('#tg-send, #newsletter-send');
  const resize = window.ResizeObserver && new ResizeObserver(() => {
    document.documentElement.style.setProperty('--cookie-height', notice.offsetHeight + 'px');
  });

  // Keep the space reserved while paused so the form doesn't jump.
  let timer;
  function pause() {
    clearTimeout(timer);
    notice.classList.add('is-paused');
  }

  function resumeLater(event) {
    if (form.contains(event.relatedTarget)) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => notice.classList.remove('is-paused'), formPauseMs);
  }

  function hide() {
    notice.hidden = true;
    notice.classList.remove('is-paused');
    clearTimeout(timer);
    form?.removeEventListener('focusin', pause);
    form?.removeEventListener('focusout', resumeLater);
    resize?.disconnect();
  }

  notice.querySelector('[data-cookie-dismiss="page"]').addEventListener('click', hide);
  notice.querySelector('[data-cookie-dismiss="remember"]').addEventListener('click', () => {
    hide();
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The notice stays closed on this page even if saving fails.
    }
  });
  addEventListener('storage', event => {
    if (event.key === key && event.newValue === '1') {
      hide();
    }
  });
  addEventListener('pageshow', event => {
    if (event.persisted && accepted()) {
      hide();
    }
  });

  form?.addEventListener('focusin', pause);
  form?.addEventListener('focusout', resumeLater);
  notice.hidden = false;
  resize?.observe(notice);
}());
