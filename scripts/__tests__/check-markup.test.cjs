'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkHome } = require('../check-markup.cjs');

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
