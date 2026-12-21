'use strict';

const { parseHTML } = require('linkedom');

function checkHome(html) {
  const { document } = parseHTML(html);
  if (document.querySelector('.fitness, .fitness-block')) {
    throw new Error('check-build: the archived fitness promotion is back on the home page');
  }
  for (const link of document.querySelectorAll('a[href]')) {
    const url = new URL(link.getAttribute('href'), 'https://estetika.zvenfit.ru/');
    if (url.hostname === 'zvenfit.ru' || url.hostname === 'www.zvenfit.ru') {
      throw new Error('check-build: the home page must not link to the fitness club');
    }
  }

  // Both desktop and mobile equipment sections precede the same newsletter.
  const sections = [...document.querySelectorAll('main > *')];
  const equipment = sections.findIndex(el => el.classList.contains('equipment'));
  const newsletter = sections.findIndex(el => el.classList.contains('activity'));
  const dividers = sections.slice(equipment + 1, newsletter).filter(el => el.classList.contains('divider'));
  if (equipment < 0 || newsletter <= equipment || dividers.length !== 1 ||
      dividers[0].hidden || dividers[0] !== sections[newsletter - 1]) {
    throw new Error('check-build: expected one divider between the equipment and newsletter sections');
  }
}

function checkNotice(html, page) {
  const { document } = parseHTML(html);
  const notices = document.querySelectorAll('[data-cookie-consent]');
  const buttons = document.querySelectorAll('[data-cookie-consent] button');
  const button = buttons[0];
  if (notices.length !== 1 || buttons.length !== 1 ||
      !button.matches('button[type="button"][data-cookie-dismiss]') ||
      button.matches('[hidden], [disabled], [aria-disabled="true"]') ||
      button.textContent.trim() !== 'Понятно') {
    throw new Error(`check-build: ${page} must have a single enabled notice dismiss button`);
  }
  const versioned = [...document.querySelectorAll('script[src]')].some(script => {
    const [file, query] = script.getAttribute('src').split('?');
    return file === '/js/cookie-notice.js' && new URLSearchParams(query).get('v');
  });
  if (!versioned) {
    throw new Error(`check-build: ${page} must load the versioned notice script`);
  }
}

module.exports = { checkHome, checkNotice };
