'use strict';

const { defineConfig, devices } = require('@playwright/test');

const consentProfile = process.env.ZVENFIT_CONSENT_TEST_PROFILE;
const isConsentTest = Boolean(consentProfile);
const consentSpec = '**/cookie-consent.spec.js';
const PORT = isConsentTest ? 4175 : 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

module.exports = defineConfig({
  testDir: 'tests/visual',
  ...(isConsentTest ? { testMatch: consentSpec } : { testIgnore: consentSpec }),
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  timeout: 60_000,
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    },
  },
  use: {
    baseURL: BASE_URL,
    ...(isConsentTest ? {
      serviceWorkers: 'block',
      launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server'] },
    } : {}),
    trace: 'on-first-retry',
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    colorScheme: 'light',
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'tablet-chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 768, height: 1024 },
      },
    },
    {
      name: 'mobile-chrome',
      use: {
        ...devices['Pixel 7'],
      },
    },
  ],
  webServer: {
    command: isConsentTest
      ? `ASSET_VERSION=playwright NODE_ENV=production node -e "require('./scripts/build-static.cjs').runConsentTestBuild()" && NO_UPDATE_CHECK=1 ./node_modules/.bin/serve node_modules/.cache/zvenfit-consent -l tcp://127.0.0.1:${PORT} --no-clipboard --no-port-switching`
      : `LEAD_API_URL=https://example.invalid/lead ASSET_VERSION=playwright NODE_ENV=production npm run build && ./node_modules/.bin/serve dist -l ${PORT} --no-clipboard`,
    url: BASE_URL,
    reuseExistingServer: !isConsentTest && !process.env.CI,
    timeout: 120_000,
  },
});
