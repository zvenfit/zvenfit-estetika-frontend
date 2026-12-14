'use strict';

const fs = require('fs');
const { createHash } = require('node:crypto');
const path = require('path');
const CleanCSS = require('clean-css');
const { validCounterId } = require('./consent-config.cjs');
const { checkAnalytics, trackerPattern, assetVersionPattern } = require('./check-analytics.cjs');

const rootDir = path.join(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const productionDistDir = path.join(rootDir, 'dist');
const consentTestDistDir = path.join(rootDir, 'node_modules/.cache/zvenfit-consent');
const structuredDataConfigPath = path.join(__dirname, 'structured-data.config.json');
const consentConfigPath = path.join(__dirname, 'cookie-consent.config.json');
const consentRoutes = new Set(['/', '/form/']);
const openGraphMarker = '<!-- ZvenFit Estetika: open-graph -->';
const structuredDataMarker = '<!-- ZvenFit Estetika: structured-data -->';
const SITE_CSS_SOURCE = 'zvenfit-kosmetologiya.webflow.css';
const SITE_CSS_MIN = 'zvenfit-kosmetologiya.webflow.min.css';
const LEGAL_CSS_MIN = 'legal-documents.min.css';
const LEGAL_CSS_MARKER = '/* Branded editorial layout for legal documents converted from office files. */';
const LEGAL_PAGE_PATHS = new Set(['/privacy/', '/personal-data-processing/']);
const CDN_VENDOR_JS = [
  'jquery-3.5.1.min.js',
  'imask-7.6.1.min.js',
  'webflow.js',
];
const CACHE_BUST_SCRIPTS = [
  'cookie-consent.js',
  'analytics.js',
  'utm-attribution.js',
  'lead-config.js',
  'submission-id.js',
  'form-client.js',
  'lead-form.js',
  'newsletter-form.js',
  'phone-mask.js',
  'lazy-tab-images.js',
  'name-input.js',
  'custom-select.js',
  'back-button.js',
  'social-links.js',
  'ui-polish.js',
];

function loadEnvFile(filename) {
  const filepath = path.join(rootDir, filename);
  if (!fs.existsSync(filepath)) {
    return;
  }

  const content = fs.readFileSync(filepath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function getAssetsCdnBase(config) {
  return (config.assetsCdnBase || '').replace(/\/$/, '');
}

function walkHtmlFiles(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkHtmlFiles(fullPath, files);
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(fullPath);
    }
  }
  return files;
}

function getPagePath(htmlPath, baseDir) {
  const rel = path.relative(baseDir, htmlPath);
  if (rel === 'index.html') {
    return '/';
  }

  return `/${rel.replace(/index\.html$/, '').replace(/\\/g, '/')}`;
}

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function resolveSiteUrl(pathOrUrl, siteUrl) {
  if (!pathOrUrl) {
    return undefined;
  }
  if (pathOrUrl.startsWith('http')) {
    return pathOrUrl;
  }
  return `${siteUrl.replace(/\/$/, '')}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
}

function normalizeRootRelativePaths(html) {
  return html
    .replace(/href=["']form\.html["']/g, 'href="/form/"')
    .replace(/href=["']index\.html["']/g, 'href="/"');
}

function stripWebflowGenerator(html) {
  return html.replace(/\s*<meta content="Webflow" name="generator">\n?/g, '\n');
}

function stripOfficeMetadata(html) {
  return html
    .replace(
      /\s*<meta name="(?:Author|LastAuthor|Description|CreationTime|ModificationTime|Generator|CocoaVersion)"[^>]*>\n?/g,
      '\n',
    )
    .replace(/\s*<style type="text\/css">[\s\S]*?<\/style>\n?/i, '\n');
}

function minifySiteCss(distDir) {
  const distMinPath = path.join(distDir, 'css', SITE_CSS_MIN);
  const legalDistMinPath = path.join(distDir, 'css', LEGAL_CSS_MIN);
  const distSourcePath = path.join(distDir, 'css', SITE_CSS_SOURCE);

  if (!fs.existsSync(distSourcePath)) {
    console.warn(`build-static: missing public/css/${SITE_CSS_SOURCE}`);
    return;
  }

  const source = fs.readFileSync(distSourcePath, 'utf8');
  const legalMarkerIndex = source.indexOf(LEGAL_CSS_MARKER);
  const siteSource = legalMarkerIndex === -1 ? source : source.slice(0, legalMarkerIndex);
  const legalSource = legalMarkerIndex === -1 ? '' : source.slice(legalMarkerIndex);
  const result = new CleanCSS({ level: 2 }).minify(siteSource);

  if (result.errors.length > 0) {
    throw new Error(`CSS minify failed: ${result.errors.join(', ')}`);
  }

  fs.mkdirSync(path.dirname(distMinPath), { recursive: true });
  fs.writeFileSync(distMinPath, result.styles, 'utf8');

  if (legalSource) {
    const legalResult = new CleanCSS({ level: 2 }).minify(legalSource);
    if (legalResult.errors.length > 0) {
      throw new Error(`Legal CSS minify failed: ${legalResult.errors.join(', ')}`);
    }
    fs.writeFileSync(legalDistMinPath, legalResult.styles, 'utf8');
    console.log(
      `build-static: legal CSS -> css/${LEGAL_CSS_MIN} (${legalSource.length} -> ${legalResult.styles.length} bytes)`,
    );
  }

  fs.unlinkSync(distSourcePath);

  console.log(
    `build-static: css/${SITE_CSS_SOURCE} -> css/${SITE_CSS_MIN} (${siteSource.length} -> ${result.styles.length} bytes)`,
  );
}

function bustAssetUrls(html, assetVersion, assetsCdnBase) {
  let nextHtml = html;

  for (const scriptName of CACHE_BUST_SCRIPTS) {
    const pattern = new RegExp(`(/js/${scriptName})(?:\\?v=[^"']*)?`, 'g');
    nextHtml = nextHtml.replace(pattern, `$1?v=${assetVersion}`);
  }

  const cssMinLocal = `/css/${SITE_CSS_MIN}`;
  const cssMinLocalEscaped = cssMinLocal.replace(/\//g, '\\/');
  nextHtml = nextHtml.replace(
    new RegExp(`(${cssMinLocalEscaped}|/css/${SITE_CSS_SOURCE.replace('.', '\\.')})(?:\\?v=[^"']*)?`, 'g'),
    `${cssMinLocal}?v=${assetVersion}`,
  );

  const legalCssMinLocal = `/css/${LEGAL_CSS_MIN}`;
  const legalCssMinLocalEscaped = legalCssMinLocal.replace(/\//g, '\\/');
  nextHtml = nextHtml.replace(
    new RegExp(`(${legalCssMinLocalEscaped})(?:\\?v=[^"']*)?`, 'g'),
    `${legalCssMinLocal}?v=${assetVersion}`,
  );

  for (const scriptName of CDN_VENDOR_JS) {
    const cdnBase = `${assetsCdnBase}/js/${scriptName}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    nextHtml = nextHtml.replace(
      new RegExp(`(${cdnBase})(?:\\?v=[^"']*)?`, 'g'),
      `$1?v=${assetVersion}`,
    );
  }

  return nextHtml;
}

function pruneDistStaticAssets(distDir) {
  for (const folder of ['images', 'fonts']) {
    const folderPath = path.join(distDir, folder);
    if (fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true });
    }
  }

  const cssDir = path.join(distDir, 'css');
  for (const fileName of ['normalize.css', 'webflow.css', SITE_CSS_SOURCE]) {
    const filePath = path.join(cssDir, fileName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  for (const scriptName of CDN_VENDOR_JS) {
    const scriptPath = path.join(distDir, 'js', scriptName);
    if (fs.existsSync(scriptPath)) {
      fs.unlinkSync(scriptPath);
    }
  }

  for (const filePath of walkFiles(distDir)) {
    if (path.basename(filePath) === '.DS_Store') {
      fs.unlinkSync(filePath);
    }
  }
}

function walkFiles(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, files);
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function versionAssets(distDir, ...settings) {
  const hash = createHash('sha256').update(JSON.stringify(settings));
  for (const file of walkFiles(distDir).filter(file => /\.(js|css)$/.test(file)).sort()) {
    hash.update(path.relative(distDir, file)).update('\0').update(fs.readFileSync(file)).update('\0');
  }
  return 'asset-' + hash.digest('hex').slice(0, 24);
}

function consentProfile(testTarget) {
  let profile;
  let counterId = process.env.YANDEX_METRIKA_ID || '';
  if (testTarget) {
    if (!['metrika', 'lead-api'].includes(testTarget)) {
      throw new Error('cookie consent: invalid ZVENFIT_CONSENT_TEST_PROFILE');
    }
    counterId = '123456';
    profile = {
      version: 'dev-47-test-v1',
      ttlDays: 180,
      metrikaEnabled: true,
      utmTarget: testTarget,
      attributionTtlDays: 7,
      campaigns: [
        { utm_source: 'test', utm_medium: 'cpc', utm_campaign: 'consent-test' },
        { utm_source: 'test', utm_medium: 'email', utm_campaign: 'newsletter', utm_content: 'link' },
      ],
      goals: {
        form_submitted: { lead: 'lead_submitted', newsletter: 'newsletter_subscribed' },
        lead_form_click: 'lead_form_click',
        contact_click: 'contact_click',
        map_open: 'map_open',
        engagement_30s: 'engagement_30s',
        scroll_depth: 'scroll_depth',
      },
      metrikaStorageKeys: ['_ym_uid', '_ym_d', '_ym_retryReqs'],
      metrikaCookies: ['_ym_uid', '_ym_d', '_ym_isad', '_ym_visorc'].map(name => ({ name, path: '/' })),
    };
  } else {
    profile = JSON.parse(fs.readFileSync(consentConfigPath, 'utf8'));
  }

  function valid(condition, field) {
    if (!condition) {
      throw new Error(`cookie consent: invalid ${field}`);
    }
  }
  const {
    metrikaEnabled, utmTarget, version, ttlDays, attributionTtlDays, campaigns, goals, metrikaStorageKeys, metrikaCookies,
  } = profile;
  const enabled = metrikaEnabled || utmTarget !== 'off';
  valid(typeof metrikaEnabled === 'boolean', 'metrikaEnabled');
  valid(['off', 'metrika', 'lead-api'].includes(utmTarget), 'utmTarget');
  valid(utmTarget !== 'metrika' || metrikaEnabled, 'utmTarget');
  valid(!metrikaEnabled || validCounterId(counterId), 'YANDEX_METRIKA_ID');
  valid(enabled ? typeof version === 'string' && version.trim() !== '' : version == null, 'version');
  const validTtl = days => Number.isSafeInteger(days) && days > 0 && Number.isSafeInteger(days * 86400000);
  valid((!enabled && ttlDays == null) || validTtl(ttlDays), 'ttlDays');
  valid((utmTarget !== 'lead-api' && attributionTtlDays == null) || validTtl(attributionTtlDays), 'attributionTtlDays');

  const required = ['utm_source', 'utm_medium', 'utm_campaign'];
  const optional = ['utm_content', 'utm_term'];
  valid(Array.isArray(campaigns) && campaigns.every(campaign => (
    campaign && required.every(key => Object.hasOwn(campaign, key)) &&
    Object.entries(campaign).every(([key, value]) => (
      (required.includes(key) || optional.includes(key)) && typeof value === 'string' &&
      value.trim() === value && value !== '' && (utmTarget !== 'lead-api' || value.length <= 128)
    ))
  )) && (utmTarget === 'off' || campaigns.length > 0), 'campaigns');
  const goalName = value => typeof value === 'string' && value !== '' && value.trim() === value;
  valid(goals && Object.getPrototypeOf(goals) === Object.prototype && Object.entries(goals).every(([event, goal]) => {
    if (event === 'form_submitted') {
      return goal && Object.keys(goal).length === 2 && goalName(goal.lead) && goalName(goal.newsletter);
    }
    return ['form_submit_attempt', 'lead_form_click', 'contact_click', 'map_open', 'app_download_click',
      'schedule_loaded', 'schedule_event_open', 'engagement_30s', 'scroll_depth'].includes(event) && goalName(goal);
  }), 'goals');
  valid(Array.isArray(metrikaStorageKeys) && metrikaStorageKeys.every(key =>
    typeof key === 'string' && /^_ym[_a-z0-9]+$/i.test(key)), 'metrikaStorageKeys');
  valid(Array.isArray(metrikaCookies) && metrikaCookies.every(cookie =>
    cookie && typeof cookie.name === 'string' && /^_ym[_a-z0-9]+$/i.test(cookie.name) &&
    typeof cookie.path === 'string' && /^\/[a-z0-9/_-]*$/i.test(cookie.path) &&
    (cookie.domain === undefined || cookie.domain === 'estetika.zvenfit.ru')), 'metrikaCookies');
  return {
    version: version ?? null,
    ttlDays: ttlDays ?? null,
    metrikaEnabled,
    utmTarget,
    attributionTtlDays: attributionTtlDays ?? null,
    campaigns,
    goals,
    metrikaStorageKeys,
    metrikaCookies: metrikaCookies.map(({ name, path, domain }) => domain ? { name, path, domain } : { name, path }),
    counterId: metrikaEnabled ? Number(counterId) : null,
  };
}

function consentPurpose(profile, metrika, attribution) {
  return [profile.metrikaEnabled && metrika, profile.utmTarget !== 'off' && attribution].filter(Boolean).join(' и ');
}

function cookieDisclosure(html, profile) {
  if (!profile.version) {
    return html.replace(/\s*<p data-cookie-active hidden>[^<]*<\/p>/, '');
  }
  const attribution = profile.utmTarget === 'lead-api'
    ? `Метки передаются с формой. Срок в браузере — ${profile.attributionTtlDays} суток. Если сайт закрыт, запись удаляется при следующем визите.`
    : profile.utmTarget === 'metrika' ? 'Метки передаются с просмотром в Метрику.' : '';
  return html.replace(/\s*<p data-cookie-inactive>[^<]*<\/p>/, '')
    .replace('data-cookie-active hidden>', 'data-cookie-active>')
    .replace('__COOKIE_CONSENT_PURPOSE__', consentPurpose(profile,
      'считать посещения в Яндекс Метрике', 'определять, откуда посетители переходят на сайт'))
    .replace('__COOKIE_CONSENT_TTL_DAYS__', String(profile.ttlDays))
    .replace('__COOKIE_CONSENT_ATTRIBUTION__', attribution);
}

function injectConsent(html, profile, assetVersion = '1') {
  const json = JSON.stringify(profile).replaceAll('<', '\\u003c');
  const loaders = ['cookie-consent.js', 'utm-attribution.js', 'analytics.js']
    .map(file => `<script${file === 'cookie-consent.js' ? '' : ' type="module"'} src="/js/${file}?v=${assetVersion}" defer></script>`);
  const scope = consentPurpose(profile, 'статистики посещений', 'определения источников перехода');
  return html.replace('__COOKIE_CONSENT_SCOPE__', scope).replace('</head>', () => [
    `<script id="zvenfit-cookie-profile" type="application/json">${json}</script>`,
    ...loaders,
    '</head>',
  ].join('\n'));
}

function injectOpenGraphHead(html, pagePath, config, pageMeta) {
  if (html.includes(openGraphMarker) || !html.includes('</head>')) {
    return html;
  }

  const siteUrl = (process.env.SITE_URL || config.siteUrl).replace(/\/$/, '');
  const pageUrl = pagePath === '/' ? `${siteUrl}/` : `${siteUrl}${pagePath}`;
  const ogImage = resolveSiteUrl(config.openGraph?.image || config.organization.logo, siteUrl);
  const tags = [];

  if (pageMeta.noindex && !/<meta\s+name=["']robots["'][^>]*noindex/i.test(html)) {
    tags.push('<meta name="robots" content="noindex, follow">');
  }

  tags.push(
    `<link rel="canonical" href="${escapeHtmlAttr(pageUrl)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeHtmlAttr(pageUrl)}">`,
    `<meta property="og:title" content="${escapeHtmlAttr(pageMeta.title)}">`,
    `<meta property="og:description" content="${escapeHtmlAttr(pageMeta.description)}">`,
    `<meta property="og:site_name" content="${escapeHtmlAttr(config.openGraph?.siteName || config.organization.name)}">`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  );

  return html.replace('</head>', `${openGraphMarker}\n  ${tags.join('\n  ')}\n</head>`);
}

function injectStructuredData(html, pagePath, config) {
  if (html.includes(structuredDataMarker) || !html.includes('</head>') || pagePath === '/404.html') {
    return html;
  }

  const siteUrl = (process.env.SITE_URL || config.siteUrl).replace(/\/$/, '');
  const org = config.organization;
  const structured = {
    '@context': 'https://schema.org',
    '@type': org['@type'] || 'BeautySalon',
    '@id': `${siteUrl}/#organization`,
    name: org.name,
    description: org.description,
    url: `${siteUrl}/`,
    telephone: org.telephone,
    email: org.email,
    image: resolveSiteUrl(org.logo, siteUrl),
    address: org.address,
    geo: org.geo,
    hasMap: org.hasMap,
    areaServed: org.areaServed,
    openingHours: org.openingHours,
    sameAs: org.sameAs || [],
  };

  const script = `<script type="application/ld+json">${JSON.stringify(structured)}</script>`;

  return html.replace('</head>', `${structuredDataMarker}\n${script}\n</head>`);
}

function applyPageMeta(html, pageMeta) {
  let nextHtml = html;

  if (pageMeta.title) {
    nextHtml = nextHtml.replace(/<title>[^<]*<\/title>/i, `<title>${pageMeta.title}</title>`);
  }

  if (pageMeta.description && !nextHtml.includes('name="description"')) {
    nextHtml = nextHtml.replace(
      '<meta content="width=device-width',
      `<meta name="description" content="${escapeHtmlAttr(pageMeta.description)}">\n  <meta content="width=device-width`,
    );
  }

  return nextHtml;
}

function runBuild() {
  return build(null);
}

function runConsentTestBuild() {
  const testTarget = process.env.ZVENFIT_CONSENT_TEST_PROFILE;
  if (!testTarget) {
    throw new Error('cookie consent: missing ZVENFIT_CONSENT_TEST_PROFILE');
  }
  return build(testTarget);
}

function build(testTarget) {
  if (!fs.existsSync(publicDir)) {
    console.error('build-static: missing directory public/');
    process.exit(1);
  }

  const nodeEnv = process.env.NODE_ENV || 'production';
  if (nodeEnv === 'development') {
    loadEnvFile('.env.development');
  }

  if (!testTarget && process.env.ZVENFIT_CONSENT_TEST_PROFILE) {
    throw new Error('cookie consent: ZVENFIT_CONSENT_TEST_PROFILE requires the isolated test build');
  }
  const targetDir = testTarget ? consentTestDistDir : productionDistDir;
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(targetDir), '.zvenfit-build-'));
  const distDir = path.join(staging, 'next');
  const previous = path.join(staging, 'previous');
  try {
    buildSite(distDir, testTarget, nodeEnv);
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, previous);
    }
    try {
      fs.renameSync(distDir, targetDir);
    } catch (error) {
      if (fs.existsSync(previous)) {
        fs.renameSync(previous, targetDir);
      }
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
  } finally {
    // A failed rollback must leave the last intact artifact recoverable.
    if (!fs.existsSync(previous)) {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  console.log(`build-static: copied public/ -> ${path.relative(rootDir, targetDir)}/ (site assets only)`);
}

function buildSite(distDir, testTarget, nodeEnv) {
  const isDev = nodeEnv === 'development';
  const leadApiUrl = testTarget ? 'https://example.invalid/lead' :
    process.env.LEAD_API_URL || (isDev ? 'http://localhost:3000' : '');
  const versionSalt = process.env.ASSET_VERSION || '1';
  if (!assetVersionPattern.test(versionSalt)) {
    throw new Error('build-static: invalid ASSET_VERSION');
  }
  const profile = consentProfile(testTarget);
  const config = JSON.parse(fs.readFileSync(structuredDataConfigPath, 'utf8'));
  const assetsCdnBase = getAssetsCdnBase(config);

  if (!assetsCdnBase && !isDev) {
    console.warn('build-static: assetsCdnBase is empty in structured-data.config.json');
  }

  fs.cpSync(publicDir, distDir, { recursive: true });
  minifySiteCss(distDir);
  pruneDistStaticAssets(distDir);
  const assetVersion = versionAssets(distDir, versionSalt, leadApiUrl, assetsCdnBase);

  let headSnippetsInjected = 0;
  let openGraphInjected = 0;
  let structuredDataInjected = 0;
  const pagePaths = [];

  for (const htmlPath of walkHtmlFiles(distDir)) {
    const pagePath = getPagePath(htmlPath, distDir);
    pagePaths.push(pagePath);
    const source = fs.readFileSync(htmlPath, 'utf8');
    if (trackerPattern.test(source)) {
      throw new Error(`build-static: tracker reference in ${pagePath}`);
    }

    // Legal documents are standalone converted HTML files. Version their CSS,
    // but do not inject landing-page analytics, OG or JSON-LD.
    if (LEGAL_PAGE_PATHS.has(pagePath)) {
      const disclosure = pagePath === '/privacy/' ? cookieDisclosure(source, profile) : source;
      const html = bustAssetUrls(
        stripOfficeMetadata(disclosure),
        assetVersion,
        assetsCdnBase,
      );
      fs.writeFileSync(htmlPath, html, 'utf8');
      continue;
    }

    const pageMeta = config.pages?.[pagePath] || {};
    let html = source;
    const isNotFoundPage = pagePath === '/404.html';

    html = normalizeRootRelativePaths(html);
    html = stripWebflowGenerator(html);
    html = applyPageMeta(html, pageMeta);
    const withOpenGraph = isNotFoundPage ? html : injectOpenGraphHead(html, pagePath, config, pageMeta);
    if (withOpenGraph !== html) {
      openGraphInjected += 1;
    }
    const withStructuredData = injectStructuredData(withOpenGraph, pagePath, config);
    html = bustAssetUrls(withStructuredData, assetVersion, assetsCdnBase);
    if (consentRoutes.has(pagePath)) {
      html = injectConsent(html, profile, assetVersion);
      headSnippetsInjected += 1;
    }
    if (withStructuredData !== withOpenGraph) {
      structuredDataInjected += 1;
    }

    fs.writeFileSync(htmlPath, html, 'utf8');
  }

  const analyticsPath = path.join(distDir, 'js', 'analytics.js');
  fs.writeFileSync(analyticsPath, bustAssetUrls(fs.readFileSync(analyticsPath, 'utf8'), assetVersion, assetsCdnBase));

  const leadConfigPath = path.join(distDir, 'js', 'lead-config.js');
  if (fs.existsSync(leadConfigPath)) {
    fs.writeFileSync(
      leadConfigPath,
      fs.readFileSync(leadConfigPath, 'utf8').replaceAll('__LEAD_API_URL__', leadApiUrl),
      'utf8',
    );
  }

  checkAnalytics(distDir, profile, assetVersion, testTarget);

  if (headSnippetsInjected > 0) {
    console.log(`build-static: injected consent runtime into ${headSnippetsInjected} HTML file(s)`);
  }
  if (openGraphInjected > 0) {
    console.log(`build-static: injected Open Graph into ${openGraphInjected} HTML file(s)`);
  }
  if (structuredDataInjected > 0) {
    console.log(`build-static: injected structured data into ${structuredDataInjected} HTML file(s)`);
  }

  console.log(`build-static: cookie consent ${profile.version ? 'enabled' : 'disabled'} (NODE_ENV=${nodeEnv})`);

  if (!leadApiUrl) {
    console.warn('build-static: LEAD_API_URL is empty — forms will fail until it is set');
  } else {
    console.log(`build-static: LEAD_API_URL=${leadApiUrl} (NODE_ENV=${nodeEnv})`);
  }

  console.log(`build-static: ASSET_VERSION=${assetVersion}`);
  if (assetsCdnBase) {
    console.log(`build-static: assets CDN (source HTML): ${assetsCdnBase}`);
  }
  console.log(`build-static: pages=${pagePaths.join(', ')}`);
}

module.exports = {
  runBuild, runConsentTestBuild, trackerPattern, assetVersionPattern, consentTestDistDir, consentProfile, injectConsent,
  cookieDisclosure,
};

if (require.main === module) {
  runBuild();
}
