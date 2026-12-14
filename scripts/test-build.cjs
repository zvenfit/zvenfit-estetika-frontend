'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const { injectConsent, cookieDisclosure } = require('./build-static.cjs');
const literalProfile = { version: "$& $` $' <value>" };
const html = injectConsent('<head></head>', literalProfile);
const embedded = html.match(/type="application\/json">([^<]+)<\/script>/)[1];
assert.deepEqual(JSON.parse(embedded), literalProfile);

const disclosure = '<p data-cookie-active hidden>__COOKIE_CONSENT_PURPOSE__. __COOKIE_CONSENT_ATTRIBUTION__</p>';
const profileVariants = [
  { version: 'stand', metrikaEnabled: true, utmTarget: 'off', purpose: 'считать посещения в Яндекс Метрике', scope: 'статистики посещений' },
  { version: 'stand', metrikaEnabled: false, utmTarget: 'lead-api', purpose: 'определять, откуда посетители переходят на сайт', scope: 'определения источников перехода' },
];
for (const { purpose, scope, ...profile } of profileVariants) {
  assert.ok(cookieDisclosure(disclosure, profile).includes(purpose));
  for (const file of ['index.html', 'form/index.html']) {
    const page = fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
    assert.match(injectConsent(page, profile), new RegExp('для ' + scope + '\\?</p>'));
  }
}

const assetVersion = process.env.ASSET_VERSION;
process.env.LEAD_API_URL ||= 'https://example.invalid/lead';
process.env.YANDEX_METRIKA_ID ||= '123456';
process.env.ASSET_VERSION ||= 'test';
process.env.SITE_URL ||= 'https://estetika.zvenfit.ru';

const cwd = path.join(__dirname, '..');
const checks = "require('./scripts/check-build.cjs'); require('./scripts/check-performance-budget.cjs');";
const env = { ...process.env, NODE_ENV: 'production' };
delete env.ZVENFIT_CONSENT_TEST_PROFILE;

const profileFixtureDir = fs.mkdtempSync(path.join(cwd, 'node_modules', '.cookie-profile-'));
try {
  const buildFixture = path.join(profileFixtureDir, 'build-static.cjs');
  const configFixture = path.join(profileFixtureDir, 'cookie-consent.config.json');
  fs.copyFileSync(path.join(__dirname, 'build-static.cjs'), buildFixture);
  for (const name of ['check-analytics.cjs', 'consent-config.cjs']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(profileFixtureDir, name));
  }
  const { metrikaCookies, ...config } = require('./cookie-consent.config.json');
  const cookie = { name: '_ym_uid', path: '/', domain: 'estetika.zvenfit.ru' };
  fs.writeFileSync(configFixture, JSON.stringify({
    ...config, metrikaCookies: [{ ...cookie, privateNote: 'internal' }], privateNote: 'internal',
  }));
  const { consentProfile } = require(buildFixture);
  const first = consentProfile();
  assert.equal(Object.hasOwn(first, 'privateNote'), false);
  assert.deepEqual(first.metrikaCookies, [cookie]);
  fs.writeFileSync(configFixture, JSON.stringify({ ...config, metrikaCookies }));
  assert.deepEqual(consentProfile().metrikaCookies, metrikaCookies);
  const leadProfile = { ...config, version: 'test', ttlDays: 180, utmTarget: 'lead-api', attributionTtlDays: 7,
    campaigns: [{ utm_source: 'test', utm_medium: 'cpc', utm_campaign: 'a'.repeat(128) }], metrikaCookies };
  fs.writeFileSync(configFixture, JSON.stringify(leadProfile));
  assert.equal(consentProfile().campaigns[0].utm_campaign.length, 128);
  leadProfile.campaigns[0].utm_campaign += 'b';
  fs.writeFileSync(configFixture, JSON.stringify(leadProfile));
  assert.throws(() => consentProfile(), /invalid campaigns/);
} finally {
  fs.rmSync(profileFixtureDir, { recursive: true, force: true });
}

const exportFixture = fs.mkdtempSync(path.join(cwd, 'node_modules', '.cookie-export-'));
try {
  const scripts = path.join(exportFixture, 'scripts');
  const source = path.join(exportFixture, 'public');
  const dist = path.join(exportFixture, 'dist');
  fs.mkdirSync(scripts);
  for (const name of ['build-static.cjs', 'check-analytics.cjs', 'consent-config.cjs', 'cookie-consent.config.json', 'structured-data.config.json']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(scripts, name));
  }
  fs.cpSync(path.join(cwd, 'public'), source, { recursive: true });
  const rebuild = () => spawnSync(process.execPath, ['scripts/build-static.cjs'], {
    cwd: exportFixture, env: { ...env, NODE_ENV: 'development' }, encoding: 'utf8',
  });
  const snapshot = () => fs.readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name)).sort()
    .map(file => [path.relative(dist, file), fs.readFileSync(file)]);
  const accepted = rebuild();
  assert.equal(accepted.status, 0, accepted.stderr);
  const previous = snapshot();
  function rejectExport(expected) {
    const rejected = rebuild();
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.match(rejected.stderr, expected);
    assert.deepEqual(snapshot(), previous, 'Rejected export must leave the previously served build intact');
  }
  const invalidExport = path.join(source, 'rejected.html');
  for (const markup of [
    '<link rel="preconnect" href="https://googlesyndication.com">',
    '<link rel="dns-prefetch" href="//googlesyndication&period;com">',
    '<noscript><img alt="" src="https://googlesyndication&#46;com/logo.png"></noscript>',
  ]) {
    fs.writeFileSync(invalidExport, markup);
    rejectExport(/tracker reference.*rejected\.html/);
  }
  fs.writeFileSync(invalidExport, '<iframe srcdoc="&lt;script&#10;src=&quot;/js/missing-fixture.js&quot;&gt;&lt;/script&gt;"></iframe>');
  rejectExport(/site asset missing: \/js\/missing-fixture\.js/);
  fs.rmSync(invalidExport);
  for (const asset of ['js/cookie-consent.js', 'js/utm-attribution.js', 'form/index.html', 'js/form-client.js']) {
    fs.rmSync(path.join(source, asset));
    rejectExport(/missing.*(?:cookie-consent|utm-attribution|form)/);
    fs.copyFileSync(path.join(cwd, 'public', asset), path.join(source, asset));
  }
  const oldHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const assetUrl = (html, script) => html.match(new RegExp('/js/' + script + '\\.js\\?v=[^"]+'))?.[0];
  fs.appendFileSync(path.join(source, 'js', 'form-client.js'), '\n// Updated form client\n');
  fs.appendFileSync(path.join(source, 'index.html'), '\n<!-- Accepted update -->\n');
  const recovered = rebuild();
  assert.equal(recovered.status, 0, recovered.stderr);
  for (const file of ['index.html', 'form/index.html']) {
    const updated = fs.readFileSync(path.join(dist, file), 'utf8');
    for (const script of ['utm-attribution', 'form-client']) {
      const previousUrl = assetUrl(oldHtml, script);
      const updatedUrl = assetUrl(updated, script);
      assert.ok(previousUrl && updatedUrl);
      assert.notEqual(updatedUrl, previousUrl);
      assert.notEqual(updatedUrl, '/js/' + script + '.js?v=' + env.ASSET_VERSION);
    }
  }
  assert.match(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'), /Accepted update/);
  console.log('E11: rejected development export leaves the previous artifact intact; corrected export replaces it');
} finally {
  fs.rmSync(exportFixture, { recursive: true, force: true });
}

const badVersion = "invalid' version";
const invalid = spawnSync(process.execPath, ['scripts/build-static.cjs'], {
  cwd, env: { ...env, ASSET_VERSION: badVersion }, encoding: 'utf8',
});
assert.equal(invalid.status, 1);
assert.match(invalid.stderr, /invalid ASSET_VERSION/);
assert.ok(!invalid.stderr.includes(badVersion));

function check(command, variables) {
  execFileSync(process.execPath, ['-e', command + checks], {
    cwd,
    env: { ...env, ...variables },
    stdio: 'inherit',
  });
}

for (const target of ['metrika', 'lead-api']) {
  const variables = { ZVENFIT_CONSENT_TEST_PROFILE: target };
  const publication = spawnSync(process.execPath, ['scripts/build-static.cjs'], {
    cwd, env: { ...env, ...variables }, encoding: 'utf8',
  });
  assert.equal(publication.status, 1);
  assert.match(publication.stderr, /ZVENFIT_CONSENT_TEST_PROFILE requires the isolated test build/);
  check("require('./scripts/build-static.cjs').runConsentTestBuild();", variables);
}
for (const mode of ['development', 'staging', 'production']) {
  const variables = { NODE_ENV: mode };
  if (mode === 'production') {
    execFileSync(process.execPath, ['scripts/build-static.cjs'], {
      cwd, env: { ...env, ...variables, ASSET_VERSION: assetVersion || 'manual' }, stdio: 'inherit',
    });
    execFileSync(process.execPath, ['-e', checks], {
      cwd, env: { ...env, ASSET_VERSION: undefined }, stdio: 'inherit',
    });
  } else {
    check("require('./scripts/build-static.cjs').runBuild();", variables);
  }
  if (require('./cookie-consent.config.json').version == null) {
    for (const route of ['index.html', 'form/index.html']) {
      const output = fs.readFileSync(path.join(cwd, 'dist', route), 'utf8');
      const profile = JSON.parse(output.match(/id="zvenfit-cookie-profile" type="application\/json">([^<]+)<\/script>/)[1]);
      const { version, counterId, metrikaEnabled, utmTarget } = profile;
      assert.deepEqual({ version: version ?? null, counterId, metrikaEnabled, utmTarget },
        { version: null, counterId: null, metrikaEnabled: false, utmTarget: 'off' });
    }
  }
}
