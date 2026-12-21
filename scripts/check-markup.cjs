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

module.exports = { checkHome };
