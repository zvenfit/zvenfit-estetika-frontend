'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const assetVersionPattern = /^[A-Za-z0-9._-]+$/;
const trackerPattern = /googletagmanager\.com|google-analytics\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|mc\.yandex\.(?:ru|com)|metrika\.yandex\.(?:ru|com)|connect\.facebook\.net|facebook\.com\/tr\b|GTM-[A-Z0-9]+/i;
const urlEntities = {
  amp: '&', apos: "'", bsol: '\\', colon: ':', commat: '@', equals: '=', gt: '>', lt: '<',
  NewLine: '\n', num: '#', percnt: '%', period: '.', quest: '?', quot: '"', semi: ';', sol: '/', Tab: '\t',
};
const site = 'https://estetika.zvenfit.ru';

function decodeAttribute(value) {
  return value.replace(/&#(x[\da-f]+|\d+);?|&([a-z][a-z\d]*);/gi, (reference, number, name) => {
    if (number) {
      const point = /^x/i.test(number) ? parseInt(number.slice(1), 16) : Number(number);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\uFFFD';
    }
    return Object.hasOwn(urlEntities, name) ? urlEntities[name] : reference;
  });
}

function checkPageAssets(html, distDir, page) {
  if (trackerPattern.test(html)) throw new Error('analytics tracker reference: ' + page);
  const base = new URL(page, site);
  const localScripts = [];
  // Scan quoted and unquoted attribute values, including markup within noscript.
  const tags = html.matchAll(/<([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi);
  for (const [, tag, markup] of tags) {
    const attributes = markup.matchAll(/([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g);
    for (const [, attribute, doubleQuoted, singleQuoted, bare] of attributes) {
      const name = attribute.toLowerCase();
      const value = decodeAttribute(doubleQuoted ?? singleQuoted ?? bare);
      if (trackerPattern.test(value)) throw new Error('analytics tracker reference: ' + page);
      if (name === 'srcdoc') {
        localScripts.push(...checkPageAssets(value, distDir, page));
        continue;
      }
      if (!/^(?:href|src|srcset|imagesrcset|data-src|poster|ping|action|formaction|data|xlink:href|content)$/.test(name)) continue;
      const candidates = name.endsWith('srcset') ? value.split(',').map(entry => entry.trim().split(/\s+/)[0])
        : name === 'ping' ? value.trim().split(/\s+/)
        : name === 'content' ? [value.replace(/^\s*\d+\s*;\s*url\s*=\s*/i, '')] : [value];
      for (const candidate of candidates) {
        if (!URL.canParse(candidate, base)) continue;
        const url = new URL(candidate, base);
        if (trackerPattern.test(url.href)) throw new Error('analytics tracker reference: ' + page);
        if (url.origin === site && /^\/(?:js|css)\//.test(url.pathname)) {
          if (!fs.existsSync(path.join(distDir, url.pathname))) {
            throw new Error('site asset missing: ' + url.pathname + ' in ' + page);
          }
          if (tag.toLowerCase() === 'script') localScripts.push(url.pathname);
        }
      }
    }
  }
  return localScripts;
}

function checkAnalytics(distDir, expected, version, testProfile) {
  const targets = ['index.html', 'form/index.html'];
  const names = ['cookie-consent', 'utm-attribution', 'analytics'];
  for (const file of [...targets, '404.html', 'privacy/index.html', 'personal-data-processing/index.html',
    'robots.txt', 'sitemap.xml']) {
    if (!fs.existsSync(path.join(distDir, file))) throw new Error('site file missing: ' + file);
  }
  for (const route of fs.readdirSync(distDir, { recursive: true }).filter(file => file.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(distDir, route), 'utf8');
    const localScripts = checkPageAssets(html, distDir, route);
    const runtime = localScripts.filter(script => names.some(name => script === '/js/' + name + '.js'));

    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\/js\/(cookie-consent|utm-attribution|analytics)\.js([^"]*)"[^>]*>/g)];
    const profiles = [...html.matchAll(/<script id="zvenfit-cookie-profile" type="application\/json">([^<]*)<\/script>/g)];
    if (!targets.includes(route)) {
      if (profiles.length || runtime.length) throw new Error('unexpected consent runtime: ' + route);
      continue;
    }
    if (profiles.length !== 1 || scripts.length !== names.length || runtime.length !== names.length) {
      throw new Error('invalid consent runtime count: ' + route);
    }
    version ||= scripts[0][2].slice('?v='.length);
    if (!assetVersionPattern.test(version)) {
      throw new Error('invalid consent asset version: ' + route);
    }
    const profile = JSON.parse(profiles[0][1]);
    if (!isDeepStrictEqual(profile, expected)) {
      throw new Error('consent profile does not match configured settings: ' + route);
    }

    for (let index = 0; index < names.length; index += 1) {
      const [tag, name, query] = scripts[index];
      if (name !== names[index] || query !== '?v=' + version || !/\bdefer\b/.test(tag) ||
          (index > 0) !== tag.includes('type="module"') ||
          scripts[index].index > html.indexOf('</head>') || scripts[index].index <= profiles[0].index ||
          scripts[index].index > html.indexOf('/js/form-client.js')) {
        throw new Error('consent scripts must load in order before form scripts: ' + route);
      }
    }
    const banner = html.match(/<section\b[^>]*\bid="cookie-consent"[^>]*\bhidden\b[^>]*>([\s\S]*?)<\/section>/)?.[1];
    if (!banner || !banner.includes('href="/privacy/#cookies"') ||
        !/data-cookie-decision="granted"[\s\S]*data-cookie-decision="denied"/.test(banner)) {
      throw new Error('missing consent banner controls or policy link: ' + route);
    }
  }
  for (const name of names) {
    if (!fs.existsSync(path.join(distDir, 'js', name + '.js'))) {
      throw new Error('consent runtime asset missing: ' + name);
    }
  }
  const analytics = fs.readFileSync(path.join(distDir, 'js/analytics.js'), 'utf8');
  if (!analytics.includes(`from '/js/utm-attribution.js?v=${version}'`)) {
    throw new Error('analytics import must use the same attribution asset version');
  }
  const privacy = fs.readFileSync(path.join(distDir, 'privacy/index.html'), 'utf8');
  if (!privacy.includes('id="cookies"')) {
    throw new Error('missing cookie disclosure');
  }
  if (expected.version != null ? !privacy.includes('data-cookie-active>')
    : !privacy.includes('data-cookie-inactive>') || privacy.includes('data-cookie-active>')) {
    throw new Error('cookie disclosure does not match the consent profile');
  }
  const leadConfig = fs.readFileSync(path.join(distDir, 'js/lead-config.js'), 'utf8');
  if (testProfile && !leadConfig.includes('https://example.invalid/lead')) {
    throw new Error('isolated consent profiles need the synthetic API');
  }
}

module.exports = { checkAnalytics, trackerPattern, assetVersionPattern };
