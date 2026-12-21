'use strict';

const fs = require('fs');
const path = require('path');
const { Script } = require('node:vm');

const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

function read(rel) {
  const file = path.join(distDir, rel);
  if (!fs.existsSync(file)) {
    throw new Error(`check-build: missing ${rel}`);
  }
  return fs.readFileSync(file, 'utf8');
}

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else files.push(path.relative(distDir, full));
  }
  return files;
}

if (!fs.existsSync(distDir)) throw new Error('check-build: dist/ is missing');

for (const rel of [
  'index.html',
  'form/index.html',
  '404.html',
  'robots.txt',
  'sitemap.xml',
  'privacy/index.html',
  'personal-data-processing/index.html',
  'css/zvenfit-kosmetologiya.webflow.min.css',
  'css/legal-documents.min.css',
  'js/cookie-notice.js',
]) read(rel);

const files = walk(distDir);
const gtmContainerId = 'GTM-KQT53D6V';
const gtmEnabled = (process.env.NODE_ENV || 'production') === 'production';
const gtmExcludedPages = new Set(['404.html', 'privacy/index.html', 'personal-data-processing/index.html']);
for (const rel of files.filter(file => file.endsWith('.html'))) {
  const html = read(rel);
  if (html.includes('__GTM_CONTAINER_ID__')) {
    throw new Error(`check-build: unresolved GTM placeholder in ${rel}`);
  }
  if (!gtmEnabled || gtmExcludedPages.has(rel)) {
    if (/googletagmanager\.com|Google Tag Manager|GTM-[A-Z0-9]+/.test(html)) {
      throw new Error(`check-build: unexpected GTM in ${rel}`);
    }
    continue;
  }

  const ids = html.match(/GTM-[A-Z0-9]+/g) || [];
  if (
    ids.length !== 2 || ids.some(id => id !== gtmContainerId) ||
    (html.match(/googletagmanager\.com\/gtm\.js\?id=/g) || []).length !== 1 ||
    (html.match(/googletagmanager\.com\/ns\.html\?id=/g) || []).length !== 1
  ) {
    throw new Error(`check-build: ${rel} must contain one GTM loader and one fallback with the configured ID`);
  }
  const loader = html.match(/<head\b[^>]*>\s*<meta\s+charset=[^>]+>\s*<!-- Google Tag Manager -->\s*<script>([\s\S]*?)<\/script>/i);
  if (!loader || !loader[1].includes('https://www.googletagmanager.com/gtm.js?id=')) {
    throw new Error(`check-build: GTM loader must follow the charset in ${rel}`);
  }
  new Script(loader[1], { filename: `${rel}:gtm` });
  if (!/<body\b[^>]*>\s*<!-- Google Tag Manager \(noscript\) -->\s*<noscript><iframe src="https:\/\/www\.googletagmanager\.com\/ns\.html\?id=GTM-[A-Z0-9]+"\s+height="0" width="0" style="display:none;visibility:hidden"><\/iframe><\/noscript>/i.test(html)) {
    throw new Error(`check-build: GTM fallback must be hidden and immediately follow body in ${rel}`);
  }
}

// Контакт для клиентов — ресепшен; юридические страницы и ссылки отзыва согласия — владелец (оператор ПДн).
const receptionEmail = 'zvenfit-reception@yandex.ru';
const ownerEmail = 'zvenfit.estetika@yandex.ru';
const allowedEmailsByPage = {
  'privacy/index.html': [ownerEmail],
  'personal-data-processing/index.html': [ownerEmail],
};
const revokeLinkPattern = /<a\b[^>]*\bhref="mailto:([^"?]+)[^"]*"[^>]*>\s*Отозвать[^<]*<\/a>/gi;
for (const rel of files.filter(file => file.endsWith('.html'))) {
  let html = read(rel);
  if (rel === 'index.html') {
    // Ссылка отзыва согласия ведёт к владельцу; вне неё на главной допустим только ресепшен.
    const revokeEmails = [...html.matchAll(revokeLinkPattern)].map(match => match[1].toLowerCase());
    if (!revokeEmails.length || revokeEmails.some(email => email !== ownerEmail)) {
      throw new Error(`check-build: the consent revocation link in ${rel} must use ${ownerEmail}`);
    }
    html = html.replace(revokeLinkPattern, '');
  }
  const allowedEmails = allowedEmailsByPage[rel] || [receptionEmail];
  const emailAddresses = html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  const unexpectedEmails = emailAddresses.filter(email => !allowedEmails.includes(email.toLowerCase()));
  if (unexpectedEmails.length) {
    throw new Error(
      `check-build: unexpected public email in ${rel}: ${[...new Set(unexpectedEmails)].join(', ')}`,
    );
  }
  if (rel === 'index.html' || rel === 'form/index.html') {
    if (!html.includes(`href="mailto:${receptionEmail}"`)) {
      throw new Error(`check-build: ${rel} must link to the reception email ${receptionEmail}`);
    }
    const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    if (!jsonLd || JSON.parse(jsonLd[1]).email !== receptionEmail) {
      throw new Error(`check-build: JSON-LD email in ${rel} must be ${receptionEmail}`);
    }
  }
}

for (const forbidden of [
  /^images\//,
  /^fonts\//,
  /\.DS_Store$/,
  /^css\/(normalize|webflow)\.css$/,
  /^css\/zvenfit-kosmetologiya\.webflow\.css$/,
  /^js\/webflow\.js$/,
  /^js\/(?:gsap-[^/]+|ScrollTrigger-[^/]+)\.js$/,
]) {
  const found = files.filter(file => forbidden.test(file));
  if (found.length) throw new Error(`check-build: forbidden files: ${found.join(', ')}`);
}

const css = read('css/zvenfit-kosmetologiya.webflow.min.css');
if (css.includes('../images/') || css.includes('../fonts/')) {
  throw new Error('check-build: CSS contains local image/font URLs');
}

for (const rel of ['index.html', 'form/index.html']) {
  const html = read(rel);
  if (html.includes('__LEAD_API_URL__') || html.includes('__ASSET_VERSION__')) {
    throw new Error(`check-build: unresolved placeholders in ${rel}`);
  }

  const notice = html.match(/<section\b[^>]*data-cookie-consent[^>]*>[\s\S]*?<\/section>/)?.[0];
  if (
    !notice || !html.includes('/js/cookie-notice.js?v=') ||
    (notice.match(/<button\b/g) || []).length !== 1 ||
    !notice.includes('data-cookie-dismiss>Понятно</button>')
  ) {
    throw new Error(`check-build: ${rel} is missing the informational cookie notice or its versioned script`);
  }

  if (html.includes('unpkg.com/imask')) {
    throw new Error(`check-build: ${rel} loads IMask from unpkg`);
  }

  if (/<form[^>]*method=["']get["']/i.test(html)) {
    throw new Error(`check-build: ${rel} contains a GET form that could expose personal data in URL`);
  }
  if (!html.includes('<noscript>') || !html.includes('tel:+79688440088')) {
    throw new Error(`check-build: ${rel} has no safe no-JS fallback`);
  }
  if (
    !html.includes('data-consent-version="2026-08-14-v2"') ||
    !html.includes('data-consent-mode="submit"')
  ) {
    throw new Error(`check-build: ${rel} has no versioned submit consent`);
  }
  if (/<input[^>]*name=["'](?:personal_data_consent|marketing_consent)["']/i.test(html)) {
    throw new Error(`check-build: ${rel} unexpectedly contains a consent checkbox`);
  }

  if (
    !html.includes(
      'https://storage.yandexcloud.net/zvenfit-estetika/js/imask-7.6.1.min.js?v=',
    ) ||
    !html.includes('integrity="sha384-UO8YwPv//GjwHj93ZlwXcDNjv3BSxdBFUB2jtiOuL3d/a0kS9E8sYvHjTBkQI8u8"')
  ) {
    throw new Error(`check-build: ${rel} does not load the pinned IMask CDN asset with SRI`);
  }
}

for (const rel of ['index.html', 'form/index.html', '404.html']) {
  const html = read(rel);
  if (!html.includes('<main')) {
    throw new Error(`check-build: missing main landmark in ${rel}`);
  }

  const phoneInputs = html.match(/<input[^>]*type=["']tel["'][^>]*>/gi) || [];
  if (phoneInputs.some(input => !/autocomplete=["']tel["']/i.test(input))) {
    throw new Error(`check-build: tel input without autocomplete=tel in ${rel}`);
  }

  if (/<img[^>]*\/logo-(?:full|mark)\.svg[^>]*alt=["']["'][^>]*>/i.test(html)) {
    throw new Error(`check-build: linked logo has an empty alt in ${rel}`);
  }
}

for (const rel of ['index.html', 'form/index.html']) {
  if (!read(rel).includes('<footer')) {
    throw new Error(`check-build: missing footer landmark in ${rel}`);
  }
}

const formPage = read('form/index.html');
for (const attribute of [
  'aria-labelledby="contact-method-label"',
  'aria-describedby="contact-method-error"',
  'aria-required="true"',
  'aria-invalid="false"',
]) {
  if (!formPage.includes(attribute)) {
    throw new Error(`check-build: contact method combobox is missing ${attribute}`);
  }
}
if (!formPage.includes('id="contact-method-error"')) {
  throw new Error('check-build: contact method field error is missing');
}
if (!formPage.includes('Выберите способ связи')) {
  throw new Error('check-build: concise contact method prompt is missing');
}

const homePage = read('index.html');
const homeClasses = [...homePage.matchAll(/\sclass\s*=\s*["']([^"']*)["']/gi)]
  .flatMap(match => match[1].split(/\s+/));
if (homeClasses.includes('fitness') || homeClasses.includes('fitness-block')) {
  throw new Error('check-build: the archived fitness promotion is back on the home page');
}
if (/<a\b[^>]*\shref\s*=\s*["'](?:https?:)?\/\/(?:www\.)?zvenfit\.ru(?:[/?#]|["'])/i.test(homePage)) {
  throw new Error('check-build: the home page must not link to the fitness club');
}
const equipment = homeClasses.indexOf('equipment');
const newsletter = homeClasses.indexOf('activity');
if (equipment < 0 || newsletter <= equipment ||
    homeClasses.slice(equipment, newsletter).filter(name => name === 'divider').length !== 1) {
  throw new Error('check-build: expected one divider between the equipment and newsletter sections');
}

if (!homePage.includes('<label class="visually-hidden" for="phone">Номер телефона</label>')) {
  throw new Error('check-build: newsletter phone input has no accessible label');
}
if (/gsap|ScrollTrigger/i.test(homePage)) {
  throw new Error('check-build: home page still loads the removed motion libraries');
}
if (!homePage.includes('data-marketing-consent="submit"')) {
  throw new Error('check-build: newsletter has no marketing consent on submit');
}
for (const motionHook of [
  '61539419-ce88-ac6e-2be5-a18971d536e7',
  '61539419-ce88-ac6e-2be5-a18971d536e2',
]) {
  if (homePage.includes(motionHook)) {
    throw new Error(`check-build: legacy card motion hook remains: ${motionHook}`);
  }
}
if (!homePage.includes('w-layout-blockcontainer home-hero w-container')) {
  throw new Error('check-build: static home hero class is missing');
}
if (!homePage.includes('w-layout-blockcontainer studio-about w-container')) {
  throw new Error('check-build: static about class is missing');
}
if (!homePage.includes('/js/ui-polish.js?v=')) {
  throw new Error('check-build: UI polish script is missing or has no cache version');
}
if (!homePage.includes('class="mobile-booking-cta"')) {
  throw new Error('check-build: mobile booking CTA is missing');
}

for (const { rel, canonical } of [
  { rel: 'privacy/index.html', canonical: 'https://estetika.zvenfit.ru/privacy/' },
  {
    rel: 'personal-data-processing/index.html',
    canonical: 'https://estetika.zvenfit.ru/personal-data-processing/',
  },
]) {
  const legal = read(rel);
  if (legal.includes('ZvenFit Estetika: analytics') || legal.includes('application/ld+json')) {
    throw new Error(`check-build: legal document received landing-page injections: ${rel}`);
  }
  if (
    !legal.includes('/css/zvenfit-kosmetologiya.webflow.min.css?v=') ||
    !legal.includes('/css/legal-documents.min.css?v=')
  ) {
    throw new Error(`check-build: legal document CSS is missing or has no cache version: ${rel}`);
  }
  if (!legal.includes(`<link rel="canonical" href="${canonical}">`)) {
    throw new Error(`check-build: legal document has an incorrect canonical URL: ${rel}`);
  }
  if (!legal.includes('<span>ЗВЕНФИТ ЭСТЕТИКА</span>')) {
    throw new Error(`check-build: legal footer has an incorrect brand name: ${rel}`);
  }
  if (/<meta name="(?:Author|LastAuthor|Generator)"|<style type="text\/css">/i.test(legal)) {
    throw new Error(`check-build: office metadata or inline export styles remain in ${rel}`);
  }
}

for (const legacyRel of [
  'documents/privacy-policy.html',
  'documents/personal-data-processing.html',
]) {
  if (files.includes(legacyRel)) {
    throw new Error(`check-build: legacy legal document must not be present in dist: ${legacyRel}`);
  }
}

const notFound = read('404.html');
if (!/<meta\s+name=["']robots["'][^>]*noindex/i.test(notFound)) {
  throw new Error('check-build: 404 must be noindex');
}
if (notFound.includes('ZvenFit Estetika: analytics') || notFound.includes('application/ld+json')) {
  throw new Error('check-build: 404 received analytics or structured data');
}

console.log(`check-build: OK (${files.length} dist files)`);

require('./check-analytics.cjs').checkAnalytics(distDir, ['404.html', 'privacy/index.html', 'personal-data-processing/index.html']);
