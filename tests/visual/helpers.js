'use strict';

const { assetsCdnBase } = require('../../scripts/structured-data.config.json');

/** Register API mocks after this guard so they take priority over blocked POSTs. */
async function blockNoisyRequests(page, baseURL) {
  await page.route('**/*', route => {
    const request = route.request();
    const url = request.url();
    if (request.method() === 'GET' && (url.startsWith(baseURL + '/') || url.startsWith(assetsCdnBase + '/'))) {
      return route.fallback();
    }
    return route.abort();
  });
}

/** Wait until fonts and visible media are ready before screenshots. */
async function waitForVisualStable(page) {
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  });

  await page.waitForFunction(() => {
    return [...document.images].every(img => img.loading === 'lazy' || img.complete);
  });

  // CSS background-image loads are not observable; short settle for CDN assets.
  await page.waitForTimeout(500);
}

module.exports = { blockNoisyRequests, waitForVisualStable };
