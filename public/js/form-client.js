(function () {
  'use strict';

  const timeoutMs = 45000;
  const successMs = 5000;
  function consentGrant() {
    try {
      return window.__ZVENFIT_COOKIE_CONSENT?.getGrant() || null;
    } catch {
      return null;
    }
  }
  function attribution(grant) {
    try {
      return grant && window.__ZVENFIT_ATTRIBUTION?.forForm(grant);
    } catch {
      return null;
    }
  }
  function messageFor(kind, status) {
    if (status === 429) {
      return 'Слишком много попыток. Подождите 10 минут и попробуйте снова.';
    }
    if (status === 400 || status === 413 || status === 415) {
      return `Проверьте ${kind === 'lead' ? 'заполнение полей' : 'номер телефона'} и попробуйте снова.`;
    }
    if (status === 503) {
      return `Не удалось сохранить ${kind === 'lead' ? 'заявку' : 'подписку'}. Попробуйте ещё раз через минуту.`;
    }

    return 'Сервис временно недоступен. Попробуйте ещё раз позже.';
  }
  async function post(apiUrl, payload) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
  function mount(options) {
    const form = document.querySelector(options.form);
    const root = document.querySelector(options.root);
    if (!form || !root) {
      return;
    }
    const successBlock = root.querySelector('.success-message');
    const errorBlock = root.querySelector('.error-message');
    const errorText = errorBlock?.firstElementChild || errorBlock;
    const submitButton = form.querySelector('[type="submit"]');
    const defaultLabel = submitButton?.value || 'Отправить';
    let submissionId = '';
    let successTimer;
    let requestPending = false;

    function state(next, message) {
      clearTimeout(successTimer);
      successTimer = null;
      form.style.display = next === 'success' ? 'none' : '';
      if (successBlock) {
        successBlock.style.display = next === 'success' ? 'block' : 'none';
      }
      if (errorBlock) {
        errorBlock.style.display = next === 'error' ? 'block' : 'none';
        if (next === 'error') {
          if (message && errorText) {
            errorText.textContent = message;
          }
          errorBlock.focus();
        }
      }
    }

    function submitting(active) {
      requestPending = active;
      form.setAttribute('aria-busy', String(active));
      if (submitButton) {
        submitButton.disabled = active;
        submitButton.value = active ? 'Отправляем...' : defaultLabel;
      }
    }

    function trackFormEvent(event, grant) {
      if (!grant || consentGrant() !== grant) {
        return;
      }
      try {
        window.__ZVENFIT_ANALYTICS?.track(event, { form_type: options.kind });
      } catch {
        // Analytics must not interrupt form handling.
      }
    }

    // Enter also activates this button; click precedes native validation.
    submitButton?.addEventListener('click', function () {
      if (!requestPending && !submitButton.disabled) {
        trackFormEvent('form_submit_attempt', consentGrant());
      }
    });

    state(null);
    options.ready?.();
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (requestPending) {
        return;
      }
      const grant = consentGrant();
      state(null);

      if (!submissionId && typeof window.__ZVENFIT_CREATE_SUBMISSION_ID === 'function') {
        submissionId = window.__ZVENFIT_CREATE_SUBMISSION_ID();
      }
      const payload = options.payload(form, submissionId);
      payload.consents = { version: form.dataset.consentVersion, personal_data: form.dataset.consentMode === 'submit', marketing: form.dataset.marketingConsent === 'submit' };
      if (options.validate && !options.validate(payload)) {
        return;
      }

      const apiUrl = (window.ZVENFIT_LEAD_API || '').trim();
      if (!apiUrl || apiUrl === '__LEAD_API_URL__') {
        state('error', 'Онлайн-форма временно недоступна. Позвоните нам: +7 (968) 844-00-88.');
        return;
      }

      submitting(true);
      try {
        const utm = attribution(grant);
        if (utm && Object.keys(utm).length && consentGrant() === grant) {
          payload.utm = utm;
        }
        const response = await post(apiUrl, payload);
        if (!response.ok) {
          state('error', messageFor(options.kind, response.status));
          return;
        }
        const data = await response.json().catch(() => ({}));
        if (!data.ok) {
          state('error', 'Ответ сервиса не подтверждён. Попробуйте отправить форму ещё раз.');
          return;
        }

        form.reset();
        submissionId = '';
        options.afterReset?.();
        state('success');
        successBlock?.scrollIntoView({ block: 'nearest' });
        // Honeypot responses have no persisted submission ID.
        if (data.ok === true && typeof data.submission_id === 'string' && data.submission_id.trim()) {
          trackFormEvent('form_submitted', grant);
        }
        successTimer = setTimeout(() => state(null), successMs);
      } catch (error) {
        state(
          'error',
          error && error.name === 'AbortError'
            ? 'Ответ занимает больше обычного. Проверьте интернет и попробуйте снова.'
            : 'Не удалось связаться с сервисом. Проверьте интернет и попробуйте снова.',
        );
      } finally {
        submitting(false);
      }
    }, true);
  }

  window.__ZVENFIT_FORM_CLIENT = { mount };
})();
