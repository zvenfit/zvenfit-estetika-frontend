'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const runtime = fs.readFileSync(path.join(__dirname, '../../public/js/utm-attribution.js'), 'utf8')
  .replace(/^export /gm, '');
const campaign = { utm_source: 'ad', utm_medium: 'cpc', utm_campaign: 'summer' };

function landing({ blocked = false, granted = true, target = 'lead-api' } = {}) {
  const grant = granted ? { decidedAt: Date.now() } : null;
  const profile = { version: 'test', utmTarget: target, attributionTtlDays: 1, campaigns: [campaign] };
  const window = {
    __ZVENFIT_COOKIE_CONSENT: {
      getGrant: () => grant,
      subscribe: callback => callback(grant ? 'granted' : 'denied', grant, true),
    },
  };
  const context = {
    window, URLSearchParams, performance, addEventListener() {}, clearTimeout() {},
    location: { search: '?' + new URLSearchParams({ ...campaign, gclid: 'excluded' }) },
    document: {
      getElementById: () => ({ textContent: JSON.stringify(profile) }),
      addEventListener() {},
    },
  };
  let reads = 0;
  Object.defineProperty(context, 'localStorage', {
    get() {
      reads++;
      if (blocked) throw new DOMException('Access denied', 'SecurityError');
      // Some browsers silently ignore writes.
      return { getItem: () => null, setItem() {}, removeItem() {} };
    },
  });
  vm.runInNewContext(runtime, context);
  const result = window.__ZVENFIT_ATTRIBUTION.forForm(grant);
  return { result: result && { ...result }, reads };
}

for (const blocked of [true, false]) {
  test(`approved campaign stays available on this page when storage ${blocked ? 'throws' : 'ignores writes'}`, () => {
    const { result, reads } = landing({ blocked });
    assert.ok(reads > 0);
    assert.deepEqual(result, campaign);
  });
}

test('without a grant no campaign is read or sent, even when storage would throw', () => {
  assert.deepEqual(landing({ granted: false, blocked: true }), { result: null, reads: 0 });
});

test('a Metrika-only grant never forwards the campaign to a form', () => {
  assert.equal(landing({ target: 'metrika' }).result, null);
});
