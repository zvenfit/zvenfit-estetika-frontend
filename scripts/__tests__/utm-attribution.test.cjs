'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const runtime = fs.readFileSync(path.join(__dirname, '../../public/js/utm-attribution.js'), 'utf8');

// Model writes that succeed without actually changing the stored value.
function landing(search, { stored, allowSession = false } = {}) {
  const location = new URL('https://example.test/' + search);
  const links = ['/form/', '/form/?service=care&utm_content=hero#book', '/privacy/', 'https://other.test/form/']
    .map(href => new URL(href, location));
  let session;
  const window = {
    location,
    localStorage: {
      getItem: () => stored && JSON.stringify({ capturedAt: Date.now(), params: stored }),
      setItem() {},
    },
    sessionStorage: {
      getItem: () => session,
      setItem(key, value) {
        if (allowSession) {
          session = value;
        }
      },
    },
  };
  const document = { readyState: 'complete', links, get cookie() { return ''; }, set cookie(_) {} };
  vm.runInNewContext(runtime, { window, document, URLSearchParams });
  return links;
}

test('silent storage failure forwards only current campaign fields to same-origin booking links', () => {
  const [book, preset, privacy, external] = landing('?utm_source=ad&utm_content=tile&gclid=click&other=ignored');
  assert.deepEqual(Object.fromEntries(book.searchParams), { utm_source: 'ad', utm_content: 'tile', gclid: 'click' });
  assert.equal(preset.searchParams.get('service'), 'care');
  assert.deepEqual(preset.searchParams.getAll('utm_content'), ['hero']);
  assert.equal(preset.searchParams.get('utm_source'), 'ad');
  assert.equal(preset.hash, '#book');
  assert.equal(privacy.search, '');
  assert.equal(external.search, '');
});

test('a stale record must not suppress the fallback or leak old fields into the link', () => {
  const stored = { utm_source: 'previous', gclid: 'old' };
  assert.equal(landing('?utm_source=new', { stored })[0].search, '?utm_source=new');
  assert.equal(landing('?other=ignored', { stored })[0].search, '');
});

test('a successful session write keeps the booking URL clean', () => {
  assert.equal(landing('?utm_source=ad', { allowSession: true })[0].search, '');
});
