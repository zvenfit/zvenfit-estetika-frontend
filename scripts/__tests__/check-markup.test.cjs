'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkHome, checkNotice } = require('../check-markup.cjs');

const divider = '<div class="divider"></div>';
function home(gap) {
  return `<main><div class="equipment"></div>${gap}<div class="activity"></div></main>`;
}

test('the shared divider follows the equipment sections', () => {
  checkHome(home('<div class="equipment-mobile"></div>' + divider));
  for (const gap of [
    '', divider + divider, `<!--${divider}-->`, `<div class="equipment-mobile">${divider}</div>`,
    '<div class="divider" hidden></div>',
  ]) {
    assert.throws(() => checkHome(home(gap)), /one divider/);
  }
});

test('the archived promotion and normalized club links are rejected', () => {
  for (const href of [' https://ZvenFit.ru/', '//www.zvenfit.ru/club', 'https://zvenfit.ru?utm_source=ad']) {
    assert.throws(() => checkHome(home(`<a href="${href}">Club</a>${divider}`)), /link to the fitness club/);
  }
  assert.throws(() => checkHome(home(`<section class="fitness"></section>${divider}`)), /promotion/);
  checkHome(home(`<a href="/form/">Запись</a>${divider}`));
});

const dismiss = '<button data-cookie-dismiss class="close" type="button"> Понятно </button>';
const versioned = '<script defer src="/js/cookie-notice.js?v=test"></script>';
const notice = button => `<section data-cookie-consent hidden>${button}</section>`;

test('dismissal depends on button semantics, not attribute order or whitespace', () => {
  checkNotice(notice(dismiss) + versioned, 'form');
  for (const markup of [
    notice(''), notice(dismiss + dismiss), notice(dismiss) + notice(dismiss),
    notice(dismiss.replace('<button', '<button disabled')),
    notice(dismiss.replace('data-cookie-dismiss', 'aria-disabled="true" data-cookie-dismiss')),
    notice(dismiss.replace('Понятно', 'Принимаю')),
  ]) {
    assert.throws(() => checkNotice(markup + versioned, 'form'), /dismiss button/);
  }
});

test('a comment or empty version does not load the notice script', () => {
  for (const script of [`<!--${versioned}-->`, versioned.replace('v=test', 'v=')]) {
    assert.throws(() => checkNotice(notice(dismiss) + script, 'home'), /versioned notice script/);
  }
});
